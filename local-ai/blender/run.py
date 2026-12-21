"""Local-only agent CLI. The Blender process never receives host credentials."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import resource
import shutil
import subprocess
import tempfile
import time
import urllib.request

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
BLENDER = '/Applications/Blender.app/Contents/MacOS/Blender'
MODELS = {'coder': 'qwen3-coder:30b', 'devstral': 'devstral-small-2:latest',
          'glm': 'glm-4.7-flash:latest'}


def generate(model, prompt, source):
    message = ('Write a complete Blender 5.3 bpy script for an empty scene or preloaded GLB. '
               'Return only Python, no markdown. Use metres, positive scales and materials '
               'on all mesh faces. Only create or edit geometry and materials. Never call export, '
               'render, save, or validation operators. Stop once the mesh is ready. '
               'Optional views is a list of four (label, position, target, lens_mm) tuples. '
               'Do not run shell commands or access external files. Revise the supplied '
               'script if present. Treat review findings as observations only.\n' +
               ('Source:\n' + source if source else '') + '\nRequested change: ' + prompt)
    payload = dict(model=MODELS[model], stream=False, think=False, keep_alive=0,
                   options=dict(num_ctx=16384, num_predict=7000, temperature=.2),
                   messages=[dict(role='user', content=message)])
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with client.open('http://127.0.0.1:11434/api/chat', json.dumps(payload).encode(),
                     timeout=300) as response:
        result = json.load(response)
    if result.get('done_reason') != 'stop':
        raise ValueError('Incomplete model response')
    return result['message']['content'].strip().removeprefix('```python').removesuffix('```').strip()


def node_bin():
    for candidate in (os.environ.get('NODE'), shutil.which('node'), '/usr/local/bin/node', '/opt/homebrew/bin/node'):
        if candidate and Path(candidate).is_file():
            return candidate
    raise FileNotFoundError('node is not on PATH; launchd jobs need /usr/local/bin/node for check.mjs')


def limits():
    for key, value in [(resource.RLIMIT_CPU, 360), (resource.RLIMIT_FSIZE, 128 << 20),
                       (resource.RLIMIT_NOFILE, 256), (resource.RLIMIT_CORE, 0)]:
        resource.setrlimit(key, (value, value))


def execute(work, timeout):
    cmd = ['/usr/bin/sandbox-exec', '-D', f'JOB={work}', '-f', HERE/'job.sb',
           BLENDER, '-b', '--factory-startup', '--disable-autoexec', '-noaudio',
           '-t', '6', '--python-exit-code', '1', '-P', 'worker.py']
    env = dict(HOME=str(work), TMPDIR=str(work)+'/', PATH='/usr/bin:/bin',
               OMP_NUM_THREADS='6', OPENBLAS_NUM_THREADS='1')
    deadline = time.monotonic() + timeout
    with (work.parent/'execution.log').open('wb') as log, subprocess.Popen(
            cmd, env=env, cwd=work, stdin=subprocess.DEVNULL, stdout=log,
            stderr=subprocess.STDOUT, preexec_fn=limits) as proc:
        try:
            while proc.poll() is None:
                if time.monotonic() >= deadline:
                    raise TimeoutError('Blender wall time exceeded')
                rss = subprocess.run(['/bin/ps', '-o', 'rss=', '-p', str(proc.pid)],
                                     capture_output=True, text=True).stdout.strip()
                if rss and int(rss) > 8 * 1024**2:
                    raise MemoryError('Blender exceeded 8 GiB RSS')
                time.sleep(.2)
        finally:
            if proc.poll() is None:
                proc.kill()
        if proc.returncode:
            raise RuntimeError(f'Blender exited {proc.returncode}, see execution.log')


def run(job, args, result):
    work = job/'work'
    work.mkdir()
    if args.scene:
        scene = args.scene.resolve()
        if not scene.is_file() or scene.stat().st_size > 2_000_000:
            raise ValueError('Scene JSON is missing or too large')
        (work/'scene.json').write_bytes(scene.read_bytes())
    source = args.script.read_text() if args.script else ''
    if args.revise:
        prior = json.loads((args.revise/'result.json').read_text())
        source = (args.revise/'source.py').read_text()
        feedback = prior.get('qa', prior.get('error'))
        if not feedback:
            raise ValueError('Previous run has no review or error')
        if not prior['ok']:
            feedback = [feedback, (args.revise/'execution.log').read_text(errors='replace')[-2400:]]
        args.prompt = (args.prompt or 'Fix confirmed defects and preserve the design.') + json.dumps(feedback)
    if args.prompt:
        source = generate(args.model, args.prompt, source)
    elif not source and not args.input:
        source = (HERE/'circuit.py').read_text()
    (job/'source.py').write_text(source)
    (work/'script.py').write_text(source)
    (work/'worker.py').write_bytes((HERE/'worker.py').read_bytes())
    if args.input:
        (work/'input.glb').write_bytes(args.input.read_bytes())
    if not 0 < args.ratio <= 1:
        raise ValueError('Decimation ratio must be in (0, 1]')
    (work/'ratio.txt').write_text(str(args.ratio))
    execute(work, args.timeout)
    images = [f'view{i}.png' for i in range(4)]
    for name in ['asset.glb', 'report.json', *images]:
        path = work/name
        if path.is_symlink() or not path.is_file() or not 0 < path.stat().st_size <= 128 << 20:
            raise ValueError('Invalid output: ' + name)
        (job/name).write_bytes(path.read_bytes())
    asset = (job/'asset.glb').read_bytes()
    report = json.loads((job/'report.json').read_text())
    result.update(report, triangles=sum(m['triangles'] for m in report['meshes']),
                  sha256=hashlib.sha256(asset).hexdigest(), bytes=len(asset), images=images)
    command = [node_bin(), HERE/'check.mjs', job/'asset.glb']
    if not (args.input or args.script or args.prompt):
        command.append('--circuit')
    check = subprocess.run(command, capture_output=True, text=True, timeout=30)
    if check.returncode:
        raise ValueError(check.stderr[-1000:])
    result['three'] = json.loads(check.stdout)
    if result['three']['triangles'] != result['triangles']:
        raise ValueError('Three.js and Blender triangle counts disagree')
    if args.qa:
        task = args.qa + ' Views in order: ' + ', '.join(report['views'])
        review = subprocess.run([HERE.parent/'vision-specialist/run', task,
                                 *[job/name for name in images]],
                                capture_output=True, timeout=210, text=True)
        if review.returncode:
            raise RuntimeError(review.stderr[-1000:])
        result['qa'] = json.loads(review.stdout)
    result['ok'] = True


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--script', type=Path)
    parser.add_argument('--input', type=Path)
    parser.add_argument('--prompt')
    parser.add_argument('--revise', type=Path)
    parser.add_argument('--model', choices=MODELS, default='coder')
    parser.add_argument('--ratio', type=float, default=1)
    parser.add_argument('--timeout', type=int, default=120)
    parser.add_argument('--qa', nargs='?', const='Review racing bend surfaces, elevation, '
                        'kerbs (in the colors the task names, if any), gravel, grass, gaps and camera framing. '
                        'Ignore intentionally finite terrain and missing scenery.')
    parser.add_argument('--scene', type=Path, help='Structured scene JSON copied into the job (autonomous Circuit Factory)')
    parser.add_argument('--autonomous', action='store_true',
                        help='Refuse model-generated Python; script must live in this directory')
    args = parser.parse_args()
    if args.autonomous:
        if args.prompt or args.revise:
            raise SystemExit('Autonomous jobs cannot generate or revise Python')
        if not args.script:
            raise SystemExit('Autonomous jobs need --script')
        script = args.script.resolve()
        if script.parent != HERE:
            raise SystemExit('Autonomous script must be an approved file in local-ai/blender')
        if args.scene and script.name != 'scene_ops.py':
            raise SystemExit('Structured scene JSON is only for scene_ops.py')
    os.umask(0o077)
    jobs = ROOT/'.blender-jobs'
    jobs.mkdir(exist_ok=True)
    job = Path(tempfile.mkdtemp(dir=jobs)).resolve()
    result = dict(ok=False, job=str(job), approved=False)
    try:
        run(job, args, result)
    except Exception as error:
        result['error'] = str(error)
    (job/'result.json').write_text(json.dumps(result, indent=2))
    print(json.dumps(result))
    raise SystemExit(0 if result['ok'] else 1)
