"""Skin the local Groza body repair and pack a fresh body UV atlas.

Run with the workspace Python (numpy and Pillow). A Blender subprocess
unwraps UVs without loading the original source scene.
"""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile

import numpy as np


WORK=Path(".cache/standardize/groza-base")
PROFILE=Path(".cache/standardize/groza-physique/Lan-studio.glb")
HAND_GUIDE=Path(".cache/standardize/stylized-body/Stylized-fitted.glb")
NECK_GUIDE=Path(".cache/standardize/body-compare/Lan-fit.json")
SOURCE=Path(".cache/mmd/groza.glb")
BLENDER=Path("D:/Program Files/Blender Foundation/Blender 5.2/blender.exe")


def body_accessors(g):
    node=next(n for n in g.doc["nodes"] if n.get("name")=="StudioBody" and "mesh" in n)
    primitive,=g.doc["meshes"][node["mesh"]]["primitives"]
    return node,primitive,primitive["attributes"]


def atlas(pos,tri):
    """Unwrap on the welded body, then retrieve individual corner UVs."""
    import bpy
    mesh=bpy.data.meshes.new("Studio UV working mesh")
    mesh.from_pydata(pos.tolist(),[],tri.tolist())
    mesh.update()
    obj=bpy.data.objects.new("Studio UV working mesh",mesh)
    bpy.context.scene.collection.objects.link(obj)
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active=obj
    obj.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=np.deg2rad(55),island_margin=.004,
                             area_weight=.1,correct_aspect=False,scale_to_bounds=True)
    bpy.ops.uv.pack_islands(rotate=True,margin_method="FRACTION",margin=.003)
    bpy.ops.object.mode_set(mode="OBJECT")
    uv=np.asarray([loop.uv[:] for loop in mesh.uv_layers.active.data],dtype=float).reshape(-1,3,2)
    if not np.array_equal(tri,np.asarray([face.vertices[:] for face in mesh.polygons])):
        raise ValueError("Blender changed the UV working mesh's face order")
    # Blender's UV V increases upwards. glTF uses an upper-left origin.
    uv[:,:,1]=1-uv[:,:,1]
    du,dv=uv[:,1]-uv[:,0],uv[:,2]-uv[:,0]
    areas=np.abs(du[:,0]*dv[:,1]-du[:,1]*dv[:,0])*.5
    if not (np.isfinite(uv).all() and uv.min()>=-1e-6 and uv.max()<=1+1e-6 and np.all(areas>1e-11)):
        raise ValueError(f"Invalid atlas: {(areas<=1e-11).sum()} collapsed UV faces, extents {uv.min(),uv.max()}")
    return uv,areas


def run_atlas(pos,tri,blender):
    WORK.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=WORK) as temp:
        source=Path(temp)/"mesh.npz"
        output=Path(temp)/"atlas.npz"
        np.savez(source,pos=pos,tri=tri)
        subprocess.run([str(blender),"--background","--factory-startup","--disable-autoexec",
                        "--python-exit-code","1","--python",str(Path(__file__).resolve()),
                        "--","--atlas-worker",str(source.resolve()),str(output.resolve())],check=True)
        with np.load(output) as uv:
            return uv["corners"],uv["area"]


def project(positions, guide, guide_attributes, joint_count, side_partition=False, neighbors=12):
    reference=guide.read(guide_attributes["POSITION"]).astype(float)
    ids=guide.read(guide_attributes["JOINTS_0"])
    values=weights_values(guide,guide_attributes["WEIGHTS_0"])
    votes=np.zeros((len(positions),joint_count))
    for block in np.array_split(np.arange(len(positions)),max(1,len(positions)//80)):
        p=positions[block]
        d=np.maximum(np.sum(p*p,axis=1)[:,None]+np.sum(reference*reference,axis=1)-2*p@reference.T,0)
        if side_partition:
            opposite=(p[:,0,None]*reference[:,0]<0)&(p[:,1,None]<.86)
            d+=.1*opposite
        nearest=np.argpartition(d,neighbors-1,axis=1)[:,:neighbors]
        distances=np.take_along_axis(d,nearest,axis=1)
        blend=1/(distances+.000035)**1.5
        exact=distances<2.5e-11
        # Many guide vertices share a UV seam. Preserve their identical weights
        # when the assembled geometry reuses a real guide vertex.
        blend[exact.any(axis=1)]=exact[exact.any(axis=1)]
        blend/=blend.sum(axis=1,keepdims=True)
        for i,j in enumerate(block):
            votes[j]=np.bincount(ids[nearest[i]].ravel(),weights=(values[nearest[i]]*blend[i,:,None]).ravel(),
                                 minlength=joint_count)
    return votes


def separate_uv_overlaps(corners):
    """Detect interior triangle overlap and pack the affected faces into a free strip."""
    low, high = corners.min(axis=1), corners.max(axis=1)
    side = np.roll(corners,-1,axis=1)-corners
    axes = side[:,:,[1,0]] * [1,-1]
    axes /= np.maximum(np.linalg.norm(axes,axis=2,keepdims=True),1e-15)
    by_x = np.argsort(low[:,0])
    active = np.empty(0,dtype=int)
    relocate = []
    for face in by_x:
        active = active[high[active,0] > low[face,0]+1e-8]
        other = active[(high[active,1] > low[face,1]+1e-8) & (low[active,1] < high[face,1]-1e-8)]
        if len(other):
            normals = np.concatenate((axes[other],np.broadcast_to(axes[face],(len(other),3,2))),axis=1)
            candidate = np.einsum('ki,nji->nkj',corners[face],normals)
            previous = np.einsum('nki,nji->nkj',corners[other],normals)
            overlap = np.minimum(candidate.max(1),previous.max(1))-np.maximum(candidate.min(1),previous.min(1))
            if np.any(np.all(overlap>1e-8,axis=1)):
                relocate.append(face)
                continue
        active = np.append(active,face)
    if relocate:
        strip = .025
        cells = int(np.ceil(len(relocate)/max(1,np.ceil(len(relocate)*strip)**.5)))
        rows = int(np.ceil(len(relocate)/cells))
        cell = np.array([1/cells,strip/rows])
        corners = corners.copy()
        old = corners[relocate].copy()
        corners[:,:,1] *= 1-strip
        for i,face in enumerate(relocate):
            points = old[i]-low[face]
            size = np.maximum(high[face]-low[face],1e-12)
            scale = .88*np.min(cell/size)
            offset = cell*[i%cells,i//cells] + [0,1-strip] + .5*(cell-scale*size)
            corners[face] = points*scale + offset
    return corners,len(relocate)


def skinning(pos,tri,body,attributes,hands,hand_attributes,neck,k):
    weights=project(pos,body,attributes,k,side_partition=True)
    undirected=np.unique(np.sort(tri[:,[0,1,1,2,2,0]].reshape(-1,2),axis=1),axis=0)
    a,b=np.vstack((undirected,undirected[:,::-1])).T
    conductance=1/np.maximum(np.linalg.norm(pos[a]-pos[b],axis=1),.004)
    total=np.bincount(a,conductance,minlength=len(pos))
    x,y,_=pos.T
    around_joint=np.maximum.reduce([
        np.exp(-((y-.905)/.132)**4),
        np.exp(-((y-.479)/.077)**4),
        np.exp(-((abs(x)-.386)/.085)**4)*(y>1.25),
    ])
    gain=(.66*around_joint)[:,None]
    gain[neck]=0
    for _ in range(10):
        smooth=np.zeros_like(weights)
        np.add.at(smooth,a,weights[b]*conductance[:,None])
        weights=weights*(1-gain)+gain*smooth/np.maximum(total[:,None],1e-12)
    hand_regions=(abs(x)>.572)&(y>1.28)
    foot_regions=y<.143
    from_extremities=hand_regions|foot_regions
    extremity_influence=np.maximum(ease(.578,.628,abs(x))*hand_regions,
                                  (1-ease(.092,.143,y))*foot_regions)
    exact=project(pos[from_extremities],hands,hand_attributes,k,side_partition=True,neighbors=4)
    weights[from_extremities]+=(exact-weights[from_extremities])*extremity_influence[from_extremities,None]
    cuff_gain=(.58*np.exp(-((abs(x)-.594)/.042)**4)*(abs(x)<.634)*(y>1.28))[:,None]
    for _ in range(4):
        smooth=np.zeros_like(weights)
        np.add.at(smooth,a,weights[b]*conductance[:,None])
        weights=weights*(1-cuff_gain)+cuff_gain*smooth/np.maximum(total[:,None],1e-12)
    order=np.argsort(-weights,axis=1,kind="stable")[:,:4].astype("<u2")
    weights=np.take_along_axis(weights,order,axis=1)
    weights/=weights.sum(axis=1,keepdims=True)
    if not np.isfinite(weights).all():
        raise ValueError("Generated skin weights are invalid")
    return order,weights


def lighting(norm):
    directional=norm@[-.36,.62,.698]
    mix=.74*ease(-.27,.59,directional)+.26*np.clip(.48+.52*directional,0,1)
    low=np.array([.69,.549,.517])
    return low+(np.array([1.018,1,.997])-low)*mix[:,None]


def build(input_npz,output,manifest,blender,generation_path=None):
    geom=np.load(input_npz)
    pos=geom["pos"].astype(float)
    tri=geom["tri"].astype(int)
    neck=geom["neck"].astype(int).ravel()
    head_ids=geom["head_ids"].astype(int).ravel()
    origin=geom["origin"]
    if not (len(neck)==len(head_ids) and len(np.unique(head_ids))==14):
        raise ValueError("The Studio neck must match all 14 authoritative head indices")
    if not np.isfinite(pos).all() or len(tri)!=len(origin):
        raise ValueError("Input positions or provenance are invalid")
    body=Glb(PROFILE)
    hands=Glb(HAND_GUIDE)
    node,primitive,attrs=body_accessors(body)
    hand_node,_,hand_attrs=body_accessors(hands)
    body_joints=body.doc["skins"][node["skin"]]["joints"]
    hand_joints=hands.doc["skins"][hand_node["skin"]]["joints"]
    if [body.doc["nodes"][i]["name"] for i in body_joints]!=[hands.doc["nodes"][i]["name"] for i in hand_joints]:
        raise ValueError("Hand and body skin joint order differ")

    reference_pairs=json.loads(NECK_GUIDE.read_text(encoding="utf-8-sig"))["seamVertices"]
    legacy={r["head"]:r["body"] for r in reference_pairs}
    ref=np.array([legacy[i] for i in head_ids])
    body_pos=body.read(attrs["POSITION"])
    if np.max(np.linalg.norm(pos[neck]-body_pos[ref],axis=1))>.00008:
        raise ValueError("The assembled neck does not match the Studio head rest")
    pos[neck]=body_pos[ref]
    js,weights=skinning(pos,tri,body,attrs,hands,hand_attrs,neck,len(body_joints))
    if "hand_chains" in geom:
        from raw_stylized_hands import digit_weights,relocate_digits
        chains=geom["hand_chains"]
        fitted_joints=relocate_digits(body,node["skin"],chains,append_array)
        actual_hand=np.unique(tri[origin==2])
        for side,chain,(wrist,digits) in zip((1,-1),chains,fitted_joints):
            ids=actual_hand[pos[actual_hand,0]*side>0]
            js[ids],weights[ids]=digit_weights(pos[ids],chain,digits,wrist)
            opposite=np.ones(len(pos),dtype=bool)
            opposite[ids]=False
            foreign=opposite[:,None]&np.isin(js,digits)
            js[foreign]=wrist
            # Consolidate any duplicate influence made by replacing a digit on
            # a forearm or stitched cuff vertex with its parent wrist.
            for row in np.flatnonzero(foreign.any(1)):
                mask=js[row]==wrist
                first=np.flatnonzero(mask)[0]
                weights[row,first]=weights[row,mask].sum()
                mask[first]=False
                weights[row,mask]=0
    js[neck]=body.read(attrs["JOINTS_0"])[ref]
    weights[neck]=weights_values(body,attrs["WEIGHTS_0"])[ref]

    uv,uv_area=run_atlas(pos,tri,blender)
    if generation_path:
        uv,isolated=separate_uv_overlaps(uv)
        print("Isolated overlapping UV faces:",isolated,flush=True)
        edges=uv[:,1:]-uv[:,:1]
        uv_area=.5*np.abs(edges[:,0,0]*edges[:,1,1]-edges[:,0,1]*edges[:,1,0])
    uv_key=np.column_stack((tri.ravel(),uv.reshape(-1,2).round(7)))
    keys,index=np.unique(uv_key,axis=0,return_inverse=True)
    ind=index.reshape(tri.shape)
    logical=keys[:,0].astype(int)

    if generation_path and "editedBlenderSource" in json.loads(input_npz.with_name("geometry-provenance.json").read_text(encoding="utf-8")):
        from fixed_collar import shape_fixed_collar
        shape_fixed_collar(pos, neck)
    pts=pos[tri]
    face_norm=np.cross(pts[:,1]-pts[:,0],pts[:,2]-pts[:,0])
    norm=np.zeros_like(pos)
    for col in range(3):
        np.add.at(norm,tri[:,col],face_norm)
    norm/=np.maximum(np.linalg.norm(norm,axis=1,keepdims=True),1e-15)

    guide_norm=body.read(attrs["NORMAL"])
    guide_color=body.read(attrs["COLOR_0"])
    trunk=(body_pos[:,1]>.8)&(body_pos[:,1]<1.33)
    albedo=np.median((guide_color/lighting(guide_norm))[trunk],axis=0)
    color=np.clip(albedo*lighting(norm),0,1)
    distance=np.sum((pos[:,None]-pos[neck][None,:])**2,axis=2)
    nearest=distance.argmin(1)
    collar=ease(1.355,1.417,pos[:,1])*(1-ease(.038,.09,abs(pos[:,0])))
    color+=(guide_color[ref[nearest]]-color)*collar[:,None]
    norm[neck]=guide_norm[ref]
    color[neck]=guide_color[ref]
    seam_map=dict(zip(neck,head_ids))
    seam=[dict(body=int(i),head=int(seam_map[j])) for i,j in enumerate(logical) if j in seam_map]
    weights=weights.astype("<f4")
    js[weights==0]=0
    for key,values,component,kind in [
        ("POSITION",pos[logical],5126,"VEC3"),("NORMAL",norm[logical],5126,"VEC3"),
        ("TEXCOORD_0",keys[:,1:],5126,"VEC2"),("COLOR_0",color[logical],5126,"VEC3"),
        ("JOINTS_0",js[logical],5123,"VEC4"),("WEIGHTS_0",weights[logical],5126,"VEC4"),
    ]:
        vals=values.astype("<u2" if component==5123 else "<f4")
        attrs[key]=append_array(body,vals,component,kind)
        accessor=body.doc["accessors"][attrs[key]]
        body.doc["bufferViews"][accessor["bufferView"]]["target"]=34962
        if key=="POSITION":
            accessor.update(min=vals.min(0).tolist(),max=vals.max(0).tolist())
    primitive["indices"]=append_array(body,ind.astype("<u4").ravel(),5125,"SCALAR")
    body.doc["bufferViews"][body.doc["accessors"][primitive["indices"]]["bufferView"]]["target"]=34963
    extras=body.doc["asset"]["extras"]
    extras["aniBody"].update(source="Groza",rigSource="Lan",
        fit="Repaired local Groza skin with fitted Stylized Woman hands and feet and Lan deformation rig")
    extras["aniBody"]["physique"].update(id="groza-local-skin-v1",geometrySource="Groza",regions=["torso","pelvis","arms","legs"])
    extras["partCredits"][0]["source"]["changes"]="Used Lan skeleton, inverse binds, and existing weight and neck-paint guides."
    source_asset=Glb(SOURCE).doc["asset"]
    extras["partCredits"].extend((
        {"copyright":source_asset["copyright"],"source":{
            **source_asset["extras"]["source"],"name":"Groza",
            "changes":"Extracted the existing local skin, bridged missing surface panels, fitted it to Studio and unwrapped new body UVs."}},
        {"source":{"name":"Stylized Woman","original":"Stylized-Basemesh-Woman.fbx",
                   "license":"Local user-supplied mesh. Redistribution terms unverified.",
                   "changes":"Supplied fitted hand and foot geometry and finger skin weights."}},
    ))
    for item in hands.doc["asset"]["extras"]["partCredits"]:
        if item.get("source",{}).get("name")=="Stylized Woman":
            extras["partCredits"][-1]["source"]["sourceSha256"]=item["source"]["sourceSha256"]
    if "hand_chains" in geom:
        extras["aniBody"]["hands"]="Original Stylized Woman hand geometry with rigid similarity registration and surface-fitted digit binds"
        extras["partCredits"][-1]["source"]["changes"]="Supplied original registered hand geometry and fitted feet. New digit pivots and skin weights follow the original hand shape."
    if generation_path:
        generation=json.loads(generation_path.read_text(encoding="utf-8"))
        geometry=json.loads(input_npz.with_name("geometry-provenance.json").read_text(encoding="utf-8"))
        source_name=generation["name"]
        extras["aniBody"].update(source=source_name,fit="P2 body sculpt with fitted Stylized Woman hands and feet and the shared Studio collar")
        extras["aniBody"]["physique"].update(id=generation["variant"],geometrySource=source_name)
        extras["aniBody"]["generation"]=generation
        groza_credit=next(row["source"] for row in extras["partCredits"] if row["source"].get("name")=="Groza")
        groza_credit["changes"]=generation["referenceDescription"]
        edited=geometry.get("editedBlenderSource")
        generation_geometry=(json.loads(generation_path.with_name("geometry-provenance.json").read_text(encoding="utf-8"))
                             if edited else geometry)
        extras["partCredits"].append({"source":{"name":source_name,"author":"Tripo Studio",
            "sourceSha256":generation_geometry["generatedSource"]["sha256"],"modelId":generation["modelId"],
            "changes":"Source for the user's Blender body edit." if edited else
                      "Registered the generated body to the Studio skeleton, joined donor extremities, unwrapped and skinned the result."}})
        if edited:
            filename=Path(edited["path"]).name
            extras["aniBody"].update(source="Standard Body",editedSource={"file":filename,"sha256":edited["sha256"]},
                                     fit="User-edited body joined to Stylized Woman hands and feet and the shared Studio head.")
            extras["aniBody"]["physique"].update(id="fixed-body",geometrySource=filename)
            extras["partCredits"].append({"source":{"name":"Fixed body","original":filename,
                "sourceSha256":edited["sha256"],"changes":"Registered the user's edited mesh to the Studio rig and fitted its five attachment rims."}})
    compact(body)
    output.parent.mkdir(parents=True,exist_ok=True)
    body.save(output)
    report={"seamVertices":seam,"sourceMeshSha256":hashlib.sha256(input_npz.read_bytes()).hexdigest(),
            "geometryVertices":len(pos),"renderVertices":len(logical),"triangles":len(tri),
            "triangleOrigins":{str(int(k)):int((origin==k).sum()) for k in np.unique(origin)},
            "uvAtlas":{"algorithm":"Blender Smart UV Project and Pack Islands",
                       "minTriangleArea":float(uv_area.min()),"totalTriangleArea":float(uv_area.sum())}}
    manifest.write_text(json.dumps(report,indent=2)+"\n",encoding="utf-8")
    print(f"Saved {len(tri)} triangles with {len(logical)} render vertices and {len(seam)} neck pairs.")
    print(json.dumps(report["uvAtlas"]))


if __name__=="__main__":
    if "--atlas-worker" in sys.argv:
        start=sys.argv.index("--atlas-worker")+1
        mesh=np.load(sys.argv[start])
        corners,area=atlas(mesh["pos"],mesh["tri"])
        np.savez(sys.argv[start+1],corners=corners,area=area)
        sys.exit(0)
    from face_glb import Glb
    from fit_physique import ease
    from merge_body import append_array, compact
    from normalize_models import weights_values

    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--input",type=Path,default=WORK/"body.npz")
    p.add_argument("--output",type=Path,default=WORK/"Groza-fitted.glb")
    p.add_argument("--manifest",type=Path,default=WORK/"Groza-fit.json")
    p.add_argument("--blender",type=Path,default=BLENDER)
    p.add_argument("--generation",type=Path,help="P2 generation record for an ImageGen-derived body")
    args=p.parse_args()
    build(args.input,args.output,args.manifest,args.blender,args.generation)
