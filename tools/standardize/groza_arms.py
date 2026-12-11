"""Extract both original Groza skin sleeves in studio glTF coordinates.
Run with Blender --background --disable-autoexec --python-exit-code 1.
"""
from pathlib import Path
from collections import Counter
import bpy,bmesh,numpy as np

ROOT=Path.cwd()
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str((ROOT/'.cache/mmd/groza.glb').resolve()))
obj=bpy.data.objects['Skin']; ev=obj.evaluated_get(bpy.context.evaluated_depsgraph_get()); mesh=ev.to_mesh()
parts=[]
for side in (1,-1):
    bm=bmesh.new(); bm.from_mesh(mesh); bmesh.ops.transform(bm,matrix=ev.matrix_world,verts=bm.verts)
    bmesh.ops.remove_doubles(bm,verts=bm.verts,dist=.00002)
    # The sleeve naturally starts near .195 m. Cut further inward so the
    # original proximal edge survives; cut both sides at the glove edge.
    for x,normal in ((side*.19,(side,0,0)),(side*.59,(-side,0,0))):
        bmesh.ops.bisect_plane(bm,geom=list(bm.verts)+list(bm.edges)+list(bm.faces),dist=1e-7,plane_co=(x,0,0),plane_no=normal,clear_inner=True)
    bmesh.ops.triangulate(bm,faces=list(bm.faces)); bm.verts.index_update()
    v=np.array([tuple(k.co) for k in bm.verts]); f=np.array([[k.index for k in face.verts] for face in bm.faces],dtype=np.int32)
    # Drop zero-area source or clipping triangles before validating boundaries.
    area=np.linalg.norm(np.cross(v[f[:,1]]-v[f[:,0]],v[f[:,2]]-v[f[:,0]]),axis=1)
    f=f[area>1e-11]
    used,inv=np.unique(f,return_inverse=True);v=v[used];f=inv.reshape(-1,3)
    edge=Counter(tuple(sorted((int(a),int(b)))) for t in f for a,b in ((t[0],t[1]),(t[1],t[2]),(t[2],t[0])))
    adjacency={}
    for (a,b),n in edge.items():
        if n==1:adjacency.setdefault(a,[]).append(b);adjacency.setdefault(b,[]).append(a)
    seen=set();loops=[]
    for i in adjacency:
        if i in seen:continue
        todo=[i];seen.add(i);ids=[]
        while todo:
            k=todo.pop();ids.append(k)
            for q in adjacency[k]:
                if q not in seen:seen.add(q);todo.append(q)
        loops.append(ids)
    print('SIDE',side,'vertices',len(v),'faces',len(f),'boundary',[(len(a),v[a].min(0).round(4).tolist(),v[a].max(0).round(4).tolist()) for a in loops],flush=True)
    v[:,0]=side*np.interp(abs(v[:,0]),[.109496,.349127,.611753],[.124,.386,.641]);v[:,2]+=1.382-1.401925
    v=v[:,[0,2,1]];v[:,2]*=-1
    parts.append((v,f));bm.free()
pos=np.concatenate([x[0] for x in parts]);tri=np.concatenate([parts[0][1],parts[1][1]+len(parts[0][0])]);origin=np.ones(len(tri),dtype=np.uint8)
np.savez_compressed(ROOT/'.cache/standardize/groza-base/arms.npz',pos=pos,tri=tri,origin=origin)
print('SAVED',len(pos),len(tri),pos.min(0),pos.max(0),flush=True)
