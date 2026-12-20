"""Set hard resource limits before replacing this process with sandboxed Blender."""
import json
import os
import resource
import sys
from pathlib import Path

here = Path(__file__).resolve().parent
binary = Path(sys.argv[1]).resolve(strict=True)
app = binary.parents[2]
if app.suffix != '.app' or binary.parent != app / 'Contents' / 'MacOS':
    raise ValueError('Expected the executable inside a Blender application bundle')
threads, seconds = map(int, sys.argv[2:4])
for key, cap in ((resource.RLIMIT_CPU, seconds * threads), (resource.RLIMIT_FSIZE, 128 << 20),
                 (resource.RLIMIT_NOFILE, 256), (resource.RLIMIT_CORE, 0)):
    resource.setrlimit(key, (cap, cap))
sandbox = '/usr/bin/sandbox-exec'
# pathlib.resolve(strict=True) needs lstat on the parent directories.
profile = (here / 'job.sb').read_text()
for parent in Path.cwd().parents:
    profile += f'(allow file-read-metadata (literal {json.dumps(str(parent))}))\n'
os.execv(sandbox, [sandbox, '-D', f'JOB={Path.cwd()}', '-D', f'APP={app}', '-D', f'BINARY={binary}',
                   '-D', f'SCRIPTS={here / "blender"}', '-p', profile, str(binary),
                   '--background', '--factory-startup', '--disable-autoexec', '-noaudio',
                   '-t', str(threads), '--python-exit-code', '1', '-P', str(here / 'blender/process_car.py'),
                   '--', '--job', str(Path.cwd() / 'job.json')])
