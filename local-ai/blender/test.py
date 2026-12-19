"""Offline integration checks using the installed Blender and Three.js."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent


def run(*args, success=True):
    proc = subprocess.run([sys.executable, HERE/'run.py', *args], capture_output=True,
                          text=True, timeout=60)
    result = json.loads(proc.stdout)
    assert result['ok'] == success == (proc.returncode == 0), result
    return result


tile = run()
assert tile['three']['triangles'] == 5760 and tile['bytes'] < 1000000
assert tile['dimensions'][2] > 8
job = Path(tile['job'])
assert all((job/name).read_bytes().startswith(b'\x89PNG') for name in tile['images'])
rejected = subprocess.run(['node', HERE/'upload.mjs', job, '--approve-sha256', '0'*64],
                          capture_output=True, text=True)
assert rejected.returncode and not json.loads(rejected.stdout)['ok']
with tempfile.TemporaryDirectory() as tmp:
    script = Path(tmp)/'script.py'
    script.write_text('while True: pass')
    assert 'wall time' in run('--script', script, '--timeout', '1', success=False)['error']
    script.write_text(f'''
import socket, subprocess
for action in [lambda: open({str(HERE/'run.py')!r}), lambda: open('../blocked', 'w'),
               lambda: socket.socket().connect(('127.0.0.1', 11434)),
               lambda: subprocess.run(['/usr/bin/true'])]:
    try:
        action()
    except PermissionError:
        continue
    raise RuntimeError('Sandbox allowed unexpected access')
raise RuntimeError('All four denied')
''')
    failed = run('--script', script, success=False)
    assert 'RuntimeError: All four denied' in (Path(failed['job'])/'execution.log').read_text()
print('Blender integration checks passed')
