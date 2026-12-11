"""Export an isolated inspection GLB from the CC0 artist source.

This is an intermediate only, not the runtime pack: original multi-rig controls,
materials, rest pose and editor morph mappings still require conversion.
Run Blender in background with --disable-autoexec and the source blend loaded.
"""
from pathlib import Path
import bpy

ROOT = Path(__file__).resolve().parents[2]
names = [
    'Body Top', 'Body Bottom', 'Eyes_Rigged', 'Eyebrows', 'Eyelashes',
    'Mouth_GameReady', 'Hair Main', 'Hair Bun', 'Hair Rigged',
    'Leotard Reddit-Safe', 'Skirt', 'Tights', 'Boots_ThighHighs', 'Gloves',
    'BlenderChan Rig_rig', 'Eyes_Rig', 'Hair Rig', 'Mouth_GameReady_Rig',
]
bpy.ops.object.select_all(action='DESELECT')
for name in names:
    obj = bpy.data.objects.get(name)
    if obj is None:
        raise RuntimeError('Missing source object: ' + name)
    obj.hide_set(False)
    obj.select_set(True)
    # Export cages rather than expensive subdivision or generated helpers.
    for mod in obj.modifiers:
        if mod.type in {'SUBSURF', 'MULTIRES', 'NODES'}:
            mod.show_render = False
            mod.show_viewport = False
out = ROOT / '.cache' / 'amarillo' / 'inspection.glb'
out.parent.mkdir(parents=True, exist_ok=True)
bpy.ops.export_scene.gltf(filepath=str(out), export_format='GLB', use_selection=True,
                          export_extras=True, export_apply=False, export_animations=False)
print('INSPECTION ONLY:', out)
