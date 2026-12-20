"""Generate the per-user LaunchAgent plist without starting the service."""
import os
import plistlib
import shutil
from pathlib import Path

template = Path(__file__).with_name("app.racingcoach.car-enhancement.plist")
repo = template.resolve().parents[3]
home = Path.home()
node = shutil.which("node")
if not node:
    raise SystemExit("Node 24 required on PATH")
os.umask(0o077)
target = home / "Library/LaunchAgents" / template.name
target.parent.mkdir(exist_ok=True, parents=True)
agent = plistlib.loads(template.read_bytes())
agent["ProgramArguments"] = [
    node, f"--env-file={home}/.config/racingcoach/car-enhancement.env",
    str(repo / "local-ai/car-enhancement/worker.ts"),
]
agent["WorkingDirectory"] = str(repo)
for key in ("StandardOutPath", "StandardErrorPath"):
    agent[key] = agent[key].replace("HOME_DIR", str(home))
with target.open("xb") as out:
    plistlib.dump(agent, out)
print(target)
