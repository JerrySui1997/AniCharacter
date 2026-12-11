"""Extract bare hands from the local fitted Stylized Woman body in Blender."""
from pathlib import Path
import bpy
import bmesh
import numpy as np

work = Path('.cache/standardize')
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str((work/'stylized-body/Stylized-fitted.glb').resolve()))
body = bpy.data.objects['StudioBody']
evaluated = body.evaluated_get(bpy.context.evaluated_depsgraph_get())
mesh = evaluated.to_mesh()
parts = []
for side in (1, -1):
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.transform(bm, matrix=evaluated.matrix_world, verts=bm.verts)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=.00001)
    for point, normal in [((side*.635,0,0),(side,0,0)), ((0,0,1.15),(0,0,1))]:
        bmesh.ops.bisect_plane(bm, geom=list(bm.verts)+list(bm.edges)+list(bm.faces),
                               dist=1e-8, plane_co=point, plane_no=normal, clear_inner=True)
    bmesh.ops.triangulate(bm, faces=list(bm.faces))
    bm.verts.index_update()
    points = np.array([tuple(v.co) for v in bm.verts])
    faces = np.array([[v.index for v in face.verts] for face in bm.faces])
    triangles = points[faces]
    area = np.linalg.norm(np.cross(triangles[:,1]-triangles[:,0],triangles[:,2]-triangles[:,0]),axis=1)
    used, indices = np.unique(faces[area>1e-11], return_inverse=True)
    parts.append((points[used][:,[0,2,1]]*[1,1,-1], indices.reshape(-1,3)))
    bm.free()
evaluated.to_mesh_clear()
positions = np.vstack([p for p,_ in parts])
triangles = np.vstack((parts[0][1], parts[1][1]+len(parts[0][0])))
np.savez_compressed(work/'groza-base/hands.npz',pos=positions,tri=triangles,
                    origin=np.zeros(len(triangles),dtype=np.uint8))
