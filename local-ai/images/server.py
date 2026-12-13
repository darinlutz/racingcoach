import base64
import gc
import io
import json
import logging
import os
import threading
import time
from copy import copy
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from uuid import UUID

from PIL import Image, ImageOps


MODEL_DIR = Path(os.getenv('IMAGE_MODEL_DIR', '~/AI/Models')).expanduser()
MAX_BODY = 17 * 1024**2
MAX_IMAGE = 3 * 1024**2
MAX_ACTIVE = 4
MAX_RESULTS = 16
RETENTION = 600
IDLE_SECONDS = 300
JOB_PATH = '/v1/images/jobs/'


class RequestError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def models():
    names = []
    try:
        directories = list(MODEL_DIR.iterdir())
    except OSError:
        return []
    for directory in directories:
        if directory.name.startswith('.') or directory.is_symlink() or not directory.is_dir():
            continue
        try:
            manifest = json.loads((directory / 'model_index.json').read_text('utf8'))
        except (OSError, ValueError, RecursionError):
            continue
        if isinstance(manifest, dict) and manifest.get('_class_name') == 'ZImagePipeline':
            names.append(directory.name)
    return sorted(names, key=lambda name: (name != 'Z-Image-Turbo', name.casefold()))


def job_id(value):
    if isinstance(value, str) and len(value) == 36:
        try:
            if str(UUID(value)) == value.lower():
                return value.lower()
        except ValueError:
            pass
    raise RequestError(400, 'Invalid job ID')


def starting_image(images):
    if not isinstance(images, list) or len(images) > 4:
        raise RequestError(400, 'Expected up to four images')
    if not images:
        return None
    canvas = Image.new('RGB', (1024, 1024), 'white')
    for index, encoded in enumerate(images):
        if not isinstance(encoded, str) or not encoded:
            raise RequestError(400, 'Invalid image')
        if len(encoded) > MAX_IMAGE * 4 // 3:
            raise RequestError(413, 'Image exceeds 3 MiB')
        width = 1024 if len(images) == 1 else 512
        height = 1024 if len(images) <= 2 or (len(images) == 3 and index == 0) else 512
        left = 512 if len(images) == 3 and index else index % 2 * width
        top = 0 if height == 1024 else (index // 2) * height
        try:
            data = base64.b64decode(encoded, validate=True)
            with Image.open(io.BytesIO(data), formats=['JPEG', 'PNG', 'WEBP']) as source:
                if source.width * source.height > 24_000_000:
                    raise ValueError()
                tile = ImageOps.fit(ImageOps.exif_transpose(source).convert('RGBA'), (width, height))
                canvas.paste(tile, (left, top), tile)
        except Exception:
            raise RequestError(400, 'Invalid image') from None
    return canvas


class Pipeline:
    model = None

    def unload(self):
        if self.model is None:
            return
        import torch
        self.text = self.edit = self.model = None
        gc.collect()
        if self.device != 'cpu':
            getattr(torch, self.device).empty_cache()

    def load(self, model):
        if self.model == model:
            return
        self.unload()
        import torch
        from diffusers import ZImageImg2ImgPipeline, ZImagePipeline

        self.device = 'mps' if torch.backends.mps.is_available() else 'cuda' if torch.cuda.is_available() else 'cpu'
        dtype = torch.float32 if self.device == 'cpu' else torch.bfloat16
        text = ZImagePipeline.from_pretrained(MODEL_DIR / model, dtype=dtype, local_files_only=True).to(self.device)
        edit = ZImageImg2ImgPipeline(**text.components)
        for pipe in (text, edit):
            pipe.set_progress_bar_config(disable=True)
        self.text, self.edit, self.model = text, edit, model

    def generate(self, job, progress):
        self.load(job.model)
        progress(5)

        def step(pipe, index, timestep, values):
            if self.device == 'mps':
                import torch
                torch.mps.synchronize()
            progress(5 + 90 * (index + 1) // pipe.num_timesteps)
            return values

        turbo = 'turbo' in job.model.lower()
        pipe = self.edit if job.image is not None else self.text
        options = {'image': job.image, 'strength': 0.65} if job.image is not None else {}
        result = pipe(prompt=job.prompt, width=1024, height=1024, num_inference_steps=9 if turbo else 30,
                      guidance_scale=0.0 if turbo else 4.0, callback_on_step_end=step, **options)
        progress(98)
        output = io.BytesIO()
        result.images[0].save(output, format='PNG')
        return base64.b64encode(output.getvalue()).decode('ascii')


@dataclass
class Job:
    id: str
    model: str
    prompt: str
    image: Image.Image | None
    created: float
    status: str = 'queued'
    progress: int = 0
    finished: float | None = None
    png: str | None = None

    def finish(self, status, png=None):
        self.status = status
        self.finished = time.monotonic()
        self.prompt = ''
        self.image = None
        self.png = png
        if status == 'success':
            self.progress = 100

    def response(self):
        elapsed = (self.finished or time.monotonic()) - self.created
        result = dict(id=self.id, model=self.model, status=self.status, progress=self.progress,
                      durationMs=int(elapsed * 1000))
        if self.png:
            result['png'] = self.png
        if self.status == 'failed':
            result['error'] = 'Image generation failed'
        return result


class Canceled(Exception):
    pass


class Worker:
    def __init__(self, pipeline):
        self.pipeline = pipeline
        self.jobs = {}
        self.condition = threading.Condition()
        self.stopped = False
        self.thread = threading.Thread(target=self.run, daemon=True)
        self.thread.start()

    def close(self):
        with self.condition:
            self.stopped = True
            self.condition.notify()
        self.thread.join(timeout=2)

    def purge(self):
        with self.condition:
            completed = sorted((job.finished, job.id) for job in self.jobs.values() if job.finished is not None)
            cutoff = time.monotonic() - RETENTION
            for index, (finished, key) in enumerate(completed):
                if finished < cutoff or index < len(completed) - MAX_RESULTS:
                    del self.jobs[key]

    def submit(self, body):
        if not isinstance(body, dict):
            raise RequestError(400, 'Expected a JSON object')
        key = job_id(body.get('id'))
        model, prompt = body.get('model'), body.get('prompt')
        if model not in models():
            raise RequestError(400, 'Unknown model')
        if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 2000:
            raise RequestError(400, 'Expected a prompt of 1–2000 characters')
        with self.condition:
            if key in self.jobs:
                raise RequestError(409, 'Duplicate job ID')
            if sum(job.finished is None for job in self.jobs.values()) >= MAX_ACTIVE:
                raise RequestError(429, 'Image queue full')
        image = starting_image(body.get('images'))
        with self.condition:
            job = Job(key, model, prompt, image, time.monotonic())
            self.jobs[key] = job
            self.condition.notify()
            return job.response()

    def get(self, key, cancel=False):
        with self.condition:
            job = self.jobs.get(job_id(key))
            if not job:
                raise RequestError(404, 'Job not found')
            if cancel and job.finished is None:
                job.finish('canceled')
            return job.response()

    def process(self, job, inputs):
        def progress(percent):
            with self.condition:
                if job.finished is not None or self.stopped:
                    raise Canceled()
                job.progress = percent

        try:
            png = self.pipeline.generate(inputs, progress)
        except Canceled:
            return
        except Exception:
            png = None
        with self.condition:
            if job.finished is None:
                job.finish('success' if png else 'failed', png)

    def run(self):
        while True:
            with self.condition:
                if self.stopped:
                    return
                job = next((item for item in self.jobs.values() if item.status == 'queued'), None)
                if job:
                    job.status = 'running'
                    inputs = copy(job)
                elif self.condition.wait(timeout=IDLE_SECONDS):
                    continue
            if job:
                self.process(job, inputs)
                del job, inputs
            else:
                self.pipeline.unload()


class Handler(BaseHTTPRequestHandler):
    timeout = 15

    def log_message(self, *args):
        pass

    def reply(self, status, data):
        payload = json.dumps(data).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(payload)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(payload)

    def send_error(self, code, message=None, explain=None):
        self.reply(code, {'error': 'Invalid HTTP request'})

    def body(self):
        lengths = self.headers.get_all('Content-Length', [])
        if 'Transfer-Encoding' in self.headers or len(lengths) != 1 or not lengths[0].isdigit():
            raise RequestError(400, 'Invalid content length')
        if len(lengths[0]) > 8 or int(lengths[0]) > MAX_BODY:
            raise RequestError(413, 'Request exceeds 17 MiB')
        try:
            return json.loads(self.rfile.read(int(lengths[0])).decode('utf8'))
        except (ValueError, RecursionError):
            raise RequestError(400, 'Invalid JSON') from None

    def dispatch(self):
        hosts = {'localhost', '127.0.0.1'}
        hosts |= {f'{host}:{self.server.server_port}' for host in hosts}
        supplied = self.headers.get_all('Host', [])
        if (len(supplied) != 1 or supplied[0].lower() not in hosts or
                self.headers.get_all('X-Image-Worker') != ['1']):
            raise RequestError(403, 'Forbidden')
        if self.command == 'GET' and self.path == '/v1/images/models':
            return 200, {'models': models()}
        if self.command == 'POST' and self.path == '/v1/images/generations':
            return 202, self.server.worker.submit(self.body())
        if self.command in ('GET', 'DELETE') and self.path.startswith(JOB_PATH):
            return 200, self.server.worker.get(self.path[len(JOB_PATH):], self.command == 'DELETE')
        raise RequestError(404, 'Not found')

    def handle_request(self):
        try:
            status, data = self.dispatch()
        except RequestError as error:
            status, data = error.status, {'error': str(error)}
        except Exception:
            status, data = 500, {'error': 'Image service error'}
        self.reply(status, data)

    do_GET = do_POST = do_DELETE = handle_request


class ImageServer(HTTPServer):
    def __init__(self, port, pipeline):
        super().__init__(('127.0.0.1', port), Handler)
        self.worker = Worker(pipeline)

    def service_actions(self):
        self.worker.purge()

    def server_close(self):
        if hasattr(self, 'worker'):
            self.worker.close()
        super().server_close()


if __name__ == '__main__':
    logging.disable(logging.CRITICAL)
    os.environ['HF_HUB_OFFLINE'] = '1'
    os.environ.setdefault('PYTORCH_ENABLE_MPS_FALLBACK', '1')
    os.environ['HF_HUB_DISABLE_PROGRESS_BARS'] = '1'
    with ImageServer(int(os.getenv('IMAGE_PORT', '8791')), Pipeline()) as server:
        server.serve_forever()
