"""Print measured Blender capabilities as one JSON line. Read-only probe, not a job."""
import json
import sys

import bpy

try:
    bpy.ops.preferences.addon_enable(module="cycles")
except Exception:
    pass

engines = []
try:
    engines = [item.identifier for item in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items]
except Exception:
    engines = [getattr(bpy.context.scene.render, "engine", "")]

devices = []
compute = None
try:
    prefs = bpy.context.preferences.addons["cycles"].preferences
    compute = getattr(prefs, "compute_device_type", None)
    try:
        prefs.get_devices()
    except Exception:
        pass
    for device in getattr(prefs, "devices", []):
        devices.append({"name": device.name, "type": str(device.type), "use": bool(device.use)})
except Exception as error:
    devices = [{"error": str(error)}]

print(
    "CAPS_JSON "
    + json.dumps(
        {
            "blender": bpy.app.version_string,
            "python": sys.version.split()[0],
            "engines": engines,
            "cyclesCompute": compute,
            "devices": devices,
            "metal": any(d.get("type") == "METAL" for d in devices if isinstance(d, dict)),
        }
    ),
    flush=True,
)
