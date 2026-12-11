import bpy,os,sys
from pathlib import Path
root=Path.cwd(); folder=Path(bpy.data.filepath).parent; out=root/'assets/girush/neutral.glb'
names=['Armature','baseMesh1_A1.001','body.001','eye.L','eye.R']
bpy.ops.object.select_all(action='DESELECT')
for n in names:
 o=bpy.data.objects[n];o.hide_set(False);o.select_set(True)
 if o.type=='MESH':
  if n.startswith('eye.'):
   print('Eye mesh repaired:', n, o.data.validate(verbose=True), flush=True)
  if n=='baseMesh1_A1.001':
   bpy.context.view_layer.objects.active=o
   bpy.ops.object.modifier_apply(modifier=next(m.name for m in o.modifiers if m.type=='MIRROR'))
  armatures=[m for m in o.modifiers if m.type=='ARMATURE']
  for m in armatures:
   if m.object is None: o.modifiers.remove(m)
  for m in o.modifiers:
   if m.type=='DISPLACE':m.show_viewport=False;m.show_render=False
  filename='baseMesh_A1_body.png' if n=='body.001' else ('baseMesh_A1_face.png' if n=='baseMesh1_A1.001' else 'black_eye.png')
  mat=bpy.data.materials.new('Girush '+n);mat.use_nodes=True
  nodes=mat.node_tree.nodes; bs=nodes.get('Principled BSDF');tex=nodes.new('ShaderNodeTexImage');tex.image=bpy.data.images.load(str(folder/filename),check_existing=True);mat.node_tree.links.new(tex.outputs['Color'],bs.inputs['Base Color']);bs.inputs['Roughness'].default_value=.8
  o.data.materials.clear();o.data.materials.append(mat)
  for p in o.data.polygons:p.material_index=0;p.use_smooth=True
rig=bpy.data.objects['Armature'];rig.data.pose_position='REST';rig.scale=(.01,.01,.01)
bpy.context.view_layer.update()
bpy.ops.export_scene.gltf(filepath=str(out),export_format='GLB',use_selection=True,export_animations=False,export_apply=False,export_yup=True)
print('SAVED',out,flush=True);sys.stdout.flush();os._exit(0)



