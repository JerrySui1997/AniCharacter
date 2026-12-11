import bpy
from pathlib import Path
from mathutils import Vector
root=Path.cwd(); out=root/'.cache/standardize/groza-base'
for label,file in [('Groza','Groza base.glb'),('Stylized Woman','Stylized Woman original.glb')]:
 bpy.ops.wm.read_factory_settings(use_empty=True);bpy.ops.import_scene.gltf(filepath=str(root/'assets/local/standardized'/file));
 for o in bpy.context.scene.objects:
  if o.type=='MESH' and o.name!='StudioBody':o.hide_render=True
  elif o.type=='MESH':
   mod=o.modifiers.new('Wire review','WIREFRAME');mod.thickness=.00035;mod.use_replace=False
 s=bpy.context.scene;s.render.engine='BLENDER_WORKBENCH';s.display.shading.light='STUDIO';s.display.shading.color_type='SINGLE';s.display.shading.single_color=(.66,.68,.70);s.render.film_transparent=True;s.render.resolution_x=700;s.render.resolution_y=800;s.render.resolution_percentage=100
 bpy.ops.object.camera_add();c=bpy.context.object;s.camera=c;c.data.type='ORTHO';c.data.ortho_scale=1.9;c.location=(3,-4,1.5);c.rotation_euler=(Vector((0,0,.8))-c.location).to_track_quat('-Z','Y').to_euler();s.render.filepath=str(out/(label+'-compare.png'));bpy.ops.render.render(write_still=True)
