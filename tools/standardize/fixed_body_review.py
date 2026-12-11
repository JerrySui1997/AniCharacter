"""Create the rigged Blender editing file and render its review panels."""
from pathlib import Path
import sys
import bpy,bmesh,numpy as np
from mathutils import Vector
from mathutils.kdtree import KDTree
root=Path.cwd();cache=root/'.cache/standardize/fixed-body';out=root/'output'
sys.path.insert(0, str(Path(__file__).resolve().parent))
from fixed_collar import shape_fixed_collar
bpy.ops.wm.read_factory_settings(use_empty=True);bpy.ops.import_scene.gltf(filepath=str(cache/'Fitted.glb'))
body=next(o for o in bpy.data.objects if o.type=='MESH' and len(o.data.polygons)>1000)
source=np.load(cache/'body.npz');pos=source['pos'];tri=source['tri'];orig=source['origin'];ev=body.evaluated_get(bpy.context.evaluated_depsgraph_get());actual=np.array([ev.matrix_world@v.co for v in ev.data.vertices])[:,[0,2,1]];actual[:,2]*=-1
shape_fixed_collar(pos, source['neck'])
kd=KDTree(len(pos))
for i,p in enumerate(pos):kd.insert(p,i)
kd.balance();near=[kd.find(p) for p in actual];ids=[v[1] for v in near];lookup={tuple(sorted(t)):i for i,t in enumerate(tri)};mapped=[lookup.get(tuple(sorted(ids[i] for i in p.vertices))) for p in body.data.polygons]
if all(v is not None for v in mapped):
 attr=body.data.attributes.new('source_face','INT','FACE')
 for i,v in enumerate(mapped):attr.data[i].value=int(orig[v])
 polyattr=body.data.attributes.new('native_polygon_id','INT','FACE')
 for i,v in enumerate(mapped):polyattr.data[i].value=int(source['source_polygon_id'][v])
 print('PROVENANCE',len(mapped),'max-error',max(v[2] for v in near),flush=True)
else:print('PROVENANCE unmatched',sum(v is None for v in mapped),flush=True)
bm=bmesh.new();bm.from_mesh(body.data);n=len(bm.verts);bmesh.ops.remove_doubles(bm,verts=bm.verts,dist=1e-6);layer=bm.faces.layers.int.get('native_polygon_id');uv=bm.loops.layers.uv.active; eligible=[]
from collections import Counter
polygon_counts=Counter(int(v) for v in source['source_polygon_id'] if v>=0)
for edge in bm.edges:
 if len(edge.link_faces)!=2:continue
 a,b=edge.link_faces; pid=a[layer]
 if pid<0 or b[layer]!=pid or polygon_counts[pid]!=2:continue
 if len(a.verts)!=3 or len(b.verts)!=3:continue
 if uv and any((next(l for l in a.loops if l.vert==v)[uv].uv-next(l for l in b.loops if l.vert==v)[uv].uv).length>1e-6 for v in edge.verts):continue
 eligible.append(edge)
print('Verified native quad diagonals',len(eligible),flush=True)
bmesh.ops.dissolve_edges(bm,edges=eligible,use_verts=False,use_face_split=False)
print('WELD',n,len(bm.verts),'boundary',sum(e.is_boundary for e in bm.edges),'nonmanifold',sum(not e.is_manifold and not e.is_boundary for e in bm.edges),flush=True);bm.to_mesh(body.data);bm.free();body.data.update()
for obj in bpy.data.objects:
 if obj.type=='ARMATURE' or (obj.type=='MESH' and obj != body):obj.hide_set(True);obj.hide_render=True
bpy.context.view_layer.objects.active=body;body.select_set(True)
for screen in bpy.data.screens:
 for area in screen.areas:
  if area.type=='VIEW_3D':
   area.spaces.active.region_3d.view_location=(0,0,.85);area.spaces.active.region_3d.view_distance=2.5
bpy.context.preferences.filepaths.save_version=0
bpy.ops.wm.save_as_mainfile(filepath=str(out/'Fixed AniCharacter body.blend'))
s=bpy.context.scene;s.render.engine='BLENDER_WORKBENCH';s.display.shading.light='STUDIO';s.display.shading.color_type='SINGLE';s.display.shading.single_color=(.7,.7,.72);s.render.film_transparent=True;s.render.resolution_x=650;s.render.resolution_y=800;s.render.resolution_percentage=100
bpy.ops.object.camera_add();cam=bpy.context.object;s.camera=cam;cam.data.type='ORTHO';cam.data.ortho_scale=2.25
for name,location in [('front',(0,-4,.8)),('quarter',(3,-4,1.2)),('side',(4,0,.8))]:
 cam.location=location;cam.rotation_euler=(Vector((0,0,.8))-cam.location).to_track_quat('-Z','Y').to_euler();s.render.filepath=str(cache/(name+'-review.png'));bpy.ops.render.render(write_still=True)
