"""Read native Blender or P2 FBX geometry without modifying the input."""
import json
import sys
from pathlib import Path

import bpy
import numpy as np

if __name__=="__main__":
    source,output=map(Path,sys.argv[sys.argv.index("--")+1:])
    if source.suffix.lower()==".blend":
        bpy.ops.wm.open_mainfile(filepath=str(source),load_ui=False,use_scripts=False)
    else:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.import_scene.fbx(filepath=str(source),use_anim=False)
    bpy.context.view_layer.update()
    deps=bpy.context.evaluated_depsgraph_get()
    parts=[]
    triangle_polygons=[]
    info=[]
    offset=0
    for obj in bpy.context.scene.objects:
        if obj.type!="MESH":
            continue
        eval_obj=obj.evaluated_get(deps)
        mesh=eval_obj.to_mesh()
        p=np.asarray([eval_obj.matrix_world@v.co for v in mesh.vertices],dtype=float)
        if not len(p):
            eval_obj.to_mesh_clear()
            continue
        p=p[:,[0,2,1]]*[1,1,-1]
        mesh.calc_loop_triangles()
        f=np.asarray([t.vertices[:] for t in mesh.loop_triangles],dtype=np.int64)
        triangle_polygons.append(np.asarray([t.polygon_index for t in mesh.loop_triangles],dtype=np.int32))
        if eval_obj.matrix_world.determinant()<0:
            f=f[:,[0,2,1]]
        sizes=[len(poly.vertices) for poly in mesh.polygons]
        info.append({"mesh":obj.name,"polygons":len(sizes),"nativeQuads":sizes.count(4),
                     "nativeTriangles":sizes.count(3),"trianglesForFitting":len(f)})
        parts.append((p,f+offset))
        offset+=len(p)
        eval_obj.to_mesh_clear()
    if not parts:
        raise ValueError("FBX contains no readable mesh")
    np.savez(output,pos=np.concatenate([p for p,_ in parts]),tri=np.concatenate([f for _,f in parts]),
             metadata=json.dumps(info),polygon_id=np.concatenate(triangle_polygons))
