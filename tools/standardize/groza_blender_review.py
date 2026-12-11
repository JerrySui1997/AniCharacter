import bpy
import bmesh
import numpy as np
from pathlib import Path
from mathutils import Vector
root=Path.cwd();bpy.ops.wm.read_factory_settings(use_empty=True);bpy.ops.import_scene.gltf(filepath=str((root/'.cache/standardize/groza-base/Groza-fitted.glb').resolve()));body=next(o for o in bpy.context.scene.objects if o.type=='MESH' and o.name=='StudioBody')
source=np.load(root/'.cache/standardize/groza-base/body.npz'); origin=source['origin']
evaluated=body.evaluated_get(bpy.context.evaluated_depsgraph_get()); actual=np.array([evaluated.matrix_world @ v.co for v in evaluated.data.vertices]); actual=actual[:,[0,2,1]]; actual[:,2]*=-1
expected=source['pos'][source['tri']]
triangles=np.array([list(p.vertices) for p in body.data.polygons])
from mathutils.kdtree import KDTree
tree=KDTree(len(source['pos']))
for i,point in enumerate(source['pos']):tree.insert(point,i)
tree.balance()
logical=[]; distances=[]
for point in actual:
 _,idx,dist=tree.find(point);logical.append(idx);distances.append(dist)
lookup={tuple(sorted(t)):int(value) for t,value in zip(source['tri'],origin)}
mapped=[lookup.get(tuple(sorted(logical[i] for i in t))) for t in triangles]
if all(v is not None for v in mapped):
 attr=body.data.attributes.new('groza_source_face','INT','FACE')
 for i,value in enumerate(mapped):attr.data[i].value=value
 print('Source-face attribute stored:',len(mapped),'original:',sum(mapped),'max distance:',max(distances),flush=True)
else:print('Source-face mapping unmatched:',sum(v is None for v in mapped),'max distance:',max(distances),flush=True)
bm=bmesh.new();bm.from_mesh(body.data)
before=len(bm.verts);bmesh.ops.remove_doubles(bm,verts=bm.verts,dist=1e-6)
print('Weld',before,'to',len(bm.verts),'boundary edges',sum(e.is_boundary for e in bm.edges),'nonmanifold edges',sum(not e.is_manifold and not e.is_boundary for e in bm.edges),flush=True)
bm.to_mesh(body.data);bm.free();body.data.update()
bpy.ops.wm.save_as_mainfile(filepath=str((root/'output/Groza fitted body.blend').resolve()))
s=bpy.context.scene;s.render.engine='BLENDER_WORKBENCH';s.display.shading.light='STUDIO';s.display.shading.color_type='SINGLE';s.display.shading.single_color=(.65,.68,.7);s.render.resolution_x=600;s.render.resolution_y=700;s.render.resolution_percentage=100;s.render.film_transparent=True
bpy.ops.object.camera_add();c=bpy.context.object;s.camera=c;c.data.type='ORTHO';c.data.ortho_scale=1.9
for name,loc,wire in [('final-front',(0,-4,.8),False),('final-side',(4,0,.8),False),('final-quarter',(3,-4,1.1),False),('final-wire',(0,-4,.8),True)]:
 if wire:
  for o in bpy.context.scene.objects:
   if o.type=='MESH':
    mod=o.modifiers.new('Review wire','WIREFRAME');mod.thickness=.0006;mod.use_replace=False
 c.location=loc;c.rotation_euler=(Vector((0,0,.8))-c.location).to_track_quat('-Z','Y').to_euler();s.render.filepath=str((root/('.cache/standardize/groza-base/'+name+'.png')).resolve());bpy.ops.render.render(write_still=True)
