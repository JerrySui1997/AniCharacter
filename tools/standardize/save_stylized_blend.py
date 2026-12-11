"""Recover the selected FBX's original quad faces on the rigged studio Blender mesh."""
from pathlib import Path
from collections import Counter
import json
import struct
import bpy
import bmesh
import numpy as np
from mathutils import Vector
from mathutils.kdtree import KDTree

folder=Path('assets/local/standardized').resolve()
model=folder/'Studio character.glb'
source=np.load('.cache/standardize/stylized-body/source.npz')
polygon_ids=source['polygon_id'][source['body_faces']]
data=model.read_bytes()
length=struct.unpack_from('<I',data,12)[0]
doc=json.loads(data[20:20+length])
binary=data[28+length:]
def read(idx,width,dtype):
    a=doc['accessors'][idx]; v=doc['bufferViews'][a['bufferView']]
    return np.frombuffer(binary,dtype=dtype,count=a['count']*width,
                         offset=v.get('byteOffset',0)+a.get('byteOffset',0)).reshape(-1,width)
node=next(n for n in doc['nodes'] if n.get('name')=='StudioBody')
primitive=doc['meshes'][node['mesh']]['primitives'][0]
pos=read(primitive['attributes']['POSITION'],3,'<f4')
faces=read(primitive['indices'],1,'<u4').reshape(-1,3)
# Use position IDs for UV-split copies. Each repeated edge inside a single
# original polygon is a triangulation diagonal, whereas adjacent quads keep theirs.
uniq,mapping=np.unique(pos,axis=0,return_inverse=True)
mapping=mapping.ravel()
tri=mapping[faces[:len(polygon_ids)]]
edges=np.sort(tri[:,[0,1,1,2,2,0]].reshape(-1,2),axis=1)
entries=np.c_[np.repeat(polygon_ids,3),edges]
items,counts=np.unique(entries,axis=0,return_counts=True)
diagonals=set(map(tuple,items[counts==2,1:]))
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(model),merge_vertices=True)
obj=bpy.data.objects['StudioBody']
deps=bpy.context.evaluated_depsgraph_get()
ev=obj.evaluated_get(deps)
def world_positions(e):
    return np.asarray([e.matrix_world@v.co for v in e.data.vertices])
coords=world_positions(ev)
tree=KDTree(len(uniq))
for i,p in enumerate(uniq): tree.insert(Vector((p[0],-p[2],p[1])),i)
tree.balance()
found=[tree.find(Vector(p)) for p in coords]
assert max(v[2] for v in found)<.00001
keys=[v[1] for v in found]
mesh=bmesh.new();mesh.from_mesh(obj.data)
drop=[e for e in mesh.edges if tuple(sorted(keys[v.index] for v in e.verts)) in diagonals]
assert len(drop)==len(diagonals),(len(drop),len(diagonals))
bmesh.ops.dissolve_edges(mesh,edges=drop,use_verts=False,use_face_split=False)
mesh.to_mesh(obj.data);mesh.free();obj.data.update()
counts=Counter(len(p.vertices) for p in obj.data.polygons)
assert len(obj.data.polygons)==len(set(polygon_ids))+len(faces)-len(polygon_ids)
assert obj.data.uv_layers.active and obj.data.color_attributes and obj.vertex_groups
for item in bpy.context.scene.objects:
    if item.type=='MESH' and item.name not in ('Head','StudioBody'):
        item.hide_render=True;item.hide_set(True)
    if item.type=='ARMATURE':item.display_type='WIRE';item.hide_set(True)
    item.select_set(False)
obj.select_set(True);bpy.context.view_layer.objects.active=obj
for area in bpy.context.screen.areas:
    if area.type=='VIEW_3D':
        space=area.spaces.active
        space.region_3d.view_location=(0,0,.86);space.region_3d.view_distance=2.9
        space.region_3d.view_rotation=Vector((0,1,0)).to_track_quat('-Z','Y')
        space.overlay.show_floor=False;space.overlay.show_axis_x=False;space.overlay.show_axis_y=False
        space.shading.color_type='SINGLE';space.shading.light='STUDIO'
dest=folder/'Stylized Woman studio.blend'
bpy.context.preferences.filepaths.save_version=0
bpy.ops.wm.save_as_mainfile(filepath=str(dest),compress=True)
bpy.ops.wm.open_mainfile(filepath=str(dest),load_ui=False)
body=bpy.data.objects['StudioBody']
assert counts==Counter(len(p.vertices) for p in body.data.polygons)
after=world_positions(body.evaluated_get(bpy.context.evaluated_depsgraph_get()))
assert np.allclose(after,coords,atol=2e-6)
print('Reopened quad body',dict(counts),len(body.vertex_groups),'skin groups')
