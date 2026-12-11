"""Reimport all normalized character files in Blender and check their evaluated rest meshes."""
import bpy
import json
from pathlib import Path

root=Path('assets/local/standardized/models')
for model in json.loads((root/'catalog.json').read_text(encoding='utf-8'))['models']:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    path=root/model['glb']
    bpy.ops.import_scene.gltf(filepath=str(path.resolve()),import_pack_images=False)
    for obj in bpy.context.scene.objects:
        obj.animation_data_clear()
        if obj.type=='ARMATURE':
            for bone in obj.pose.bones:
                bone.matrix_basis.identity()
    bpy.context.view_layer.update()
    rigs=[o for o in bpy.context.scene.objects if o.type=='ARMATURE']
    depsgraph=bpy.context.evaluated_depsgraph_get()
    meshes=[o for o in bpy.context.scene.objects if o.type=='MESH' and
            len(o.data.polygons) and (o.data.materials or o.parent)]
    points=[]
    skinned=[]
    for o in meshes:
        p=o.evaluated_get(depsgraph)
        points.extend((p.matrix_world@v.co).z for v in p.data.vertices)
        skinned.extend(m.object for m in o.modifiers if m.type=='ARMATURE')
    assert rigs and skinned and all(o in rigs for o in skinned)
    assert abs(min(points))<2e-4 and abs(max(points)-1.7)<2e-4,(model['name'],min(points),max(points))
    print('REIMPORTED',model['name'],len(meshes),len(skinned),[len(r.data.bones) for r in rigs],
          min(points),max(points),flush=True)


