"""Local Video Maker test. Only run the repository's built-in scene with GPU selection."""
import bpy
import hashlib
import json
import os
import runpy
from pathlib import Path

scene_path = Path(__file__).resolve().parents[2] / "apps/web/scripts/product-shot.py"
source = scene_path.read_text()
target = Path(os.environ["AK_FRAMES"])
target.mkdir(parents=True,exist_ok=True)
digest = hashlib.sha256(source.encode() + Path(__file__).read_bytes()).hexdigest()
scene = runpy.run_path(str(scene_path))["scene"]
prefs = bpy.context.preferences.addons['cycles'].preferences
prefs.compute_device_type = os.environ.get("AK_DEVICE","METAL")
prefs.refresh_devices()
gpu = next((d for d in prefs.devices if d.type == prefs.compute_device_type),None)
if not gpu:
    raise RuntimeError("No compatible GPU, placement blocked")
for device in prefs.devices:
    device.use = device.id == gpu.id
scene.cycles.device = 'GPU'
scene.cycles.samples = 16
scene.cycles.use_denoising = True
identity = {"device":gpu.name, "backend":gpu.type, "blender":bpy.app.version_string, "scene":digest}
log = target/"render.json"
evidence = json.loads(log.read_text()) if log.exists() else {"identity":identity,"frames":{}}
if evidence['identity']!=identity:
    raise RuntimeError("Use a fresh directory for a different scene or GPU")
def checksum(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()
stop = min(int(os.environ.get("AK_LAST","60")),60)
reused = 0
for frame in range(1,stop+1):
    image = target / ("shot-%04d.png" % frame)
    if image.exists() and evidence['frames'].get(str(frame)) == checksum(image):
        reused += 1
        continue
    scene.frame_set(frame)
    scene.render.filepath=str(image)
    bpy.ops.render.render(write_still=True)
    evidence['frames'][str(frame)] = checksum(image)
    part = log.with_suffix(".tmp")
    part.write_text(json.dumps(evidence,indent=2))
    part.replace(log)
print("Video Maker",identity,"verified",stop,"reused",reused)
