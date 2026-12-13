import base64
import io
import json
import sys
import tempfile
import threading
import time
import unittest
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import Mock, patch
from uuid import uuid4

from PIL import Image

import server


def png(color):
    output = io.BytesIO()
    Image.new('RGB', (8, 8), color).save(output, 'PNG')
    return base64.b64encode(output.getvalue()).decode()


class FakePipeline:
    def __init__(self):
        self.running = threading.Event()
        self.release = threading.Event()
        self.unloaded = threading.Event()
        self.calls = []

    def generate(self, job, progress):
        self.calls.append(job.id)
        progress(40)
        self.running.set()
        self.release.wait(3)
        progress(90)
        if job.prompt == 'private':
            raise ValueError(job.prompt)
        return png('blue')

    def unload(self):
        self.unloaded.set()


class ImageTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        for name in ['A', 'Z-Image-Turbo', 'other', '.hidden']:
            folder = root / name
            folder.mkdir()
            (folder / 'model_index.json').write_text('broken' if name == 'other' else '{"_class_name":"ZImagePipeline"}')
        settings = patch.multiple(server, MODEL_DIR=root, IDLE_SECONDS=0.05)
        settings.start()
        self.addCleanup(settings.stop)
        self.pipeline = FakePipeline()
        self.http = server.ImageServer(0, self.pipeline)
        self.addCleanup(self.http.server_close)
        self.addCleanup(self.pipeline.release.set)
        thread = threading.Thread(target=self.http.serve_forever, args=(0.01,))
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.http.shutdown)
        self.body = dict(id=str(uuid4()), model='Z-Image-Turbo', prompt='test', images=[])
        self.path = server.JOB_PATH + self.body['id']

    def request(self, method='POST', path='/v1/images/generations', data=None, expected=202, **headers):
        connection = HTTPConnection(*self.http.server_address, timeout=3)
        try:
            connection.request(method, path, data, {'X-Image-Worker': '1', **headers})
            response = connection.getresponse()
            result = json.loads(response.read())
            self.assertIsNone(response.getheader('Access-Control-Allow-Origin'))
            self.assertEqual(response.status, expected, result)
            if expected >= 400:
                self.assertEqual(set(result), {'error'})
            return result
        finally:
            connection.close()

    def submit(self, expected=202, **fields):
        return self.request(data=json.dumps({**self.body, **fields}), expected=expected)

    def wait_for(self, status, path=None):
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline:
            result = self.request('GET', path or self.path, expected=200)
            if result['status'] == status:
                return result
            time.sleep(0.005)
        self.fail(f'Expected {status}, got {result["status"]}')

    def test_access_and_models(self):
        path = '/v1/images/models'
        self.assertEqual(self.request('GET', path, expected=200), {'models': ['Z-Image-Turbo', 'A']})
        self.request('GET', path, expected=403, Host='localhost.example')
        self.request('GET', path, expected=403, **{'X-Image-Worker': '0'})
        self.request('OPTIONS', path, expected=501)
        self.request('GET', self.path, expected=404)
        self.request('DELETE', server.JOB_PATH + 'bad', expected=400)

    def test_limits(self):
        self.request(data='{', expected=400)
        self.request(data='', expected=413, **{'Content-Length': str(server.MAX_BODY + 1)})
        for fields in [dict(id='bad'), dict(model='../A'), dict(prompt=' '), dict(prompt='a' * 2001),
                       dict(images=None), dict(images=['bad!']), dict(images=['AAAA']), dict(images=[''] * 5)]:
            self.submit(400, **fields)
        self.submit(413, images=['A' * (4 * 1024**2 + 4)])
        self.assertFalse(self.pipeline.calls)

    def test_success_and_cleanup(self):
        queued = self.submit(images=[png('red')])
        self.assertEqual(queued['status'], 'queued')
        self.assertEqual(set(queued), {'id', 'model', 'durationMs', 'progress', 'status'})
        self.assertTrue(self.pipeline.running.wait(1))
        self.assertEqual(self.wait_for('running')['progress'], 40)
        self.submit(409)
        self.pipeline.release.set()
        result = self.wait_for('success')
        self.assertEqual(result['png'], png('blue'))
        self.assertEqual(result['progress'], 100)
        self.assertEqual(self.request('DELETE', self.path, expected=200), result)
        self.assertTrue(self.pipeline.unloaded.wait(1))
        with patch.object(server, 'RETENTION', 0):
            self.http.worker.purge()
        self.request('GET', self.path, expected=404)

    def test_cancel_and_backpressure(self):
        self.submit()
        self.assertTrue(self.pipeline.running.wait(1))
        pending = [self.submit(id=str(uuid4()))['id'] for _ in range(server.MAX_ACTIVE - 1)]
        self.submit(429, id=str(uuid4()))
        for path in [server.JOB_PATH + pending[0], self.path]:
            self.assertEqual(self.request('DELETE', path, expected=200)['status'], 'canceled')
        self.assertEqual(self.pipeline.calls, [self.body['id']])
        self.pipeline.release.set()
        self.wait_for('success', server.JOB_PATH + pending[-1])
        self.assertEqual(self.pipeline.calls, [self.body['id'], *pending[1:]])
        self.assertNotIn('png', self.wait_for('canceled'))

    def test_safe_failure(self):
        self.pipeline.release.set()
        self.submit(prompt='private')
        self.assertNotIn('private', self.wait_for('failed')['error'])


class PipelineTests(unittest.TestCase):
    def test_three_image_layout(self):
        image = server.starting_image([png('red'), png('blue'), png('white')])
        self.assertEqual(image.getpixel((0, 1023)), (255, 0, 0))
        self.assertEqual(image.getpixel((1023, 0)), (0, 0, 255))
        self.assertEqual(image.getpixel((1023, 1023)), (255, 255, 255))

    def test_shared_weights_and_model_change(self):
        torch, diffusers = Mock(), Mock()
        torch.backends.mps.is_available.return_value = True
        load = diffusers.ZImagePipeline.from_pretrained
        text = load.return_value.to.return_value
        text.components = {'transformer': object()}
        edit = diffusers.ZImageImg2ImgPipeline.return_value

        def infer(**options):
            options['callback_on_step_end'](Mock(num_timesteps=2), 0, None, {})
            return Mock(images=[Image.new('RGB', (8, 8), 'blue')])

        text.side_effect = edit.side_effect = infer
        pipeline = server.Pipeline()
        job = server.Job(str(uuid4()), 'Z-Image-Turbo', 'prompt', None, 0)
        steps = []
        with patch.dict(sys.modules, torch=torch, diffusers=diffusers):
            self.assertEqual(pipeline.generate(job, steps.append), png('blue'))
            self.assertEqual(steps, [5, 50, 98])
            job.image = Image.new('RGB', (8, 8))
            pipeline.generate(job, steps.append)
            load.assert_called_once()
            load.return_value.to.assert_called_once_with('mps')
            diffusers.ZImageImg2ImgPipeline.assert_called_once_with(**text.components)
            self.assertIs(edit.call_args.kwargs['image'], job.image)
            pipeline.load('A')
            self.assertEqual(load.call_count, 2)
            torch.mps.empty_cache.assert_called_once()


if __name__ == '__main__':
    unittest.main()
