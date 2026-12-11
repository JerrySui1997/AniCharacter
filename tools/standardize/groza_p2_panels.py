"""Render matched candidate meshes independently; compose the exported panels."""
import bpy,numpy as np
from pathlib import Path
from mathutils import Vector
ROOT=Path.cwd();base=ROOT/'.cache/standardize/groza-p2'
for label in ('original','blockout'):
 bpy.ops.wm.read_factory_settings(use_empty=True);data=np.load(base/label/'body.npz');v=data['pos'][:,[0,2,1]].copy();v[:,1]*=-1;f=data['tri'];mesh=bpy.data.meshes.new(label);mesh.from_pydata(v.tolist(),[],f.tolist());mesh.update();obj=bpy.data.objects.new(label,mesh);bpy.context.scene.collection.objects.link(obj)
 for p in mesh.polygons:p.use_smooth=True
 clay=bpy.data.materials.new('Clay');clay.diffuse_color=(.68,.7,.72,1);mesh.materials.append(clay)
 wire=obj.copy();wire.data=obj.data.copy();bpy.context.scene.collection.objects.link(wire);dark=bpy.data.materials.new('Dark edges');dark.diffuse_color=(.03,.03,.04,1);wire.data.materials.clear();wire.data.materials.append(dark);mod=wire.modifiers.new('Edges','WIREFRAME');mod.thickness=.00035;mod.use_even_offset=False;mod.use_replace=True;wire.hide_render=True
 s=bpy.context.scene;s.render.engine='BLENDER_WORKBENCH';s.display.shading.light='STUDIO';s.display.shading.color_type='MATERIAL';s.render.film_transparent=True;s.render.resolution_x=500;s.render.resolution_y=650;s.render.resolution_percentage=100
 bpy.ops.object.camera_add();cam=bpy.context.object;s.camera=cam;cam.data.type='ORTHO';cam.data.ortho_scale=2.3
 for name,loc in [('front',(0,-4,.8)),('side',(4,0,.8)),('back',(0,4,.8)),('wire',(0,-4,.8))]:
  wire.hide_render=name!='wire';cam.location=loc;cam.rotation_euler=(Vector((0,0,.8))-cam.location).to_track_quat('-Z','Y').to_euler();s.render.filepath=str(base/label/(name+'-review.png'));bpy.ops.render.render(write_still=True)

