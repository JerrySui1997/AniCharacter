"""Register the untouched local P2 sculpt to Studio, then sew the fitted extremities.

The source GLB is read-only. Use --probe to save measurable source coordinates
before selecting the registration landmarks in registration.json.
"""
import argparse
from collections import deque
import hashlib
import heapq
import json
from pathlib import Path
import subprocess
import tempfile

import numpy as np

from attach_head import world_transforms
from face_glb import Glb
from groza_lower import compact, loops, orient, read_mesh, refine_pelvis, smoothstep
from groza_torso import zipper
from raw_stylized_hands import source_hand

WORK = Path(".cache/standardize/groza-p2")
STYLIZED = Path(".cache/standardize/stylized-body/Stylized-fitted.glb")
COLLAR_GUIDE = Path(".cache/standardize/body-compare/Lan-fitted.glb")
COLLAR_MAP = Path(".cache/standardize/body-compare/Lan-fit.json")
RAW_STYLIZED = Path(".cache/standardize/stylized-body/source.npz")
BLENDER = Path("D:/Program Files/Blender Foundation/Blender 5.2/blender.exe")


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_surface(path,blender=BLENDER):
    if path.suffix.lower() in (".fbx",".blend"):
        with tempfile.TemporaryDirectory(dir=WORK) as temp:
            converted=Path(temp)/"raw-geometry.npz"
            subprocess.run([str(blender),"--background","--factory-startup","--disable-autoexec",
                            "--python-exit-code","1","--python",str(Path(__file__).with_name("read_p2_fbx.py")),
                            "--",str(path.resolve()),str(converted.resolve())],check=True)
            with np.load(converted) as saved:
                return saved["pos"],saved["tri"],json.loads(str(saved["metadata"])),saved["polygon_id"]
    glb=Glb(path)
    world=world_transforms(glb.doc["nodes"])
    positions,faces=[],[]
    offset=0
    for i,node in enumerate(glb.doc["nodes"]):
        if "mesh" not in node:
            continue
        for primitive in glb.doc["meshes"][node["mesh"]]["primitives"]:
            if primitive.get("mode",4)!=4 or "POSITION" not in primitive["attributes"]:
                continue
            p=glb.read(primitive["attributes"]["POSITION"]).astype(float)
            if "indices" in primitive:
                f=glb.read(primitive["indices"]).reshape(-1,3).astype(np.int64)
            else:
                f=np.arange(len(p)).reshape(-1,3)
            affine=world[i]
            p=p@affine[:3,:3].T+affine[:3,3]
            if np.linalg.det(affine[:3,:3])<0:
                f=f[:,[0,2,1]]
            positions.append(p)
            faces.append(f+offset)
            offset+=len(p)
    if not positions:
        raise ValueError("No readable triangle surfaces in the P2 GLB")
    return np.concatenate(positions),np.concatenate(faces),None,None


def welded(p,f,tol,face_map=False):
    _,reps,index=np.unique(np.rint(p/tol).astype(np.int64),axis=0,return_index=True,return_inverse=True)
    f=index[f]
    keep=(f[:,0]!=f[:,1])&(f[:,1]!=f[:,2])&(f[:,2]!=f[:,0])
    retained=np.flatnonzero(keep)
    original_keys=np.sort(f[keep],axis=1)
    f=f[keep]
    _,keep=np.unique(np.sort(f,axis=1),axis=0,return_index=True)
    ordered=np.sort(keep)
    points,tri=compact(p[reps],f[ordered])
    if not face_map:
        return points,tri
    grid=np.rint(points/tol).astype(np.int64)
    raw_grid=np.rint(p[reps]/tol).astype(np.int64)
    if not np.array_equal(np.sort(grid[tri],axis=1),np.sort(raw_grid[original_keys[ordered]],axis=1)):
        raise ValueError("Welded face rows differ from original Blender triangle rows")
    return points,tri,retained[ordered]


def component_labels(n,triangles):
    graph=[[] for _ in range(n)]
    edges=np.unique(np.sort(triangles[:,[0,1,1,2,2,0]].reshape(-1,2),axis=1),axis=0)
    for a,b in edges:
        graph[a].append(b)
        graph[b].append(a)
    labels=np.full(n,-1,dtype=int)
    groups=[]
    for i in range(n):
        if labels[i]>=0:
            continue
        label=len(groups)
        labels[i]=label
        queue=deque([i])
        members=[]
        while queue:
            a=queue.popleft()
            members.append(a)
            for b in graph[a]:
                if labels[b]<0:
                    labels[b]=label
                    queue.append(b)
        groups.append(np.array(members))
    return labels,groups


def repair_zero_triangles(pos,tri):
    """Collapse only numerical slivers whose two-sided edge link is safe."""
    changed=0
    for _ in range(20):
        vertices=pos[tri]
        area=np.linalg.norm(np.cross(vertices[:,1]-vertices[:,0],vertices[:,2]-vertices[:,0]),axis=1)
        zero=np.flatnonzero(area<=1e-11)
        if not len(zero):
            return (*compact(pos,tri),changed)
        face=tri[zero[0]]
        edge_lengths=np.linalg.norm(pos[face]-pos[np.roll(face,-1)],axis=1)
        i=int(edge_lengths.argmin())
        a,b=face[i],face[(i+1)%3]
        contains_a=(tri==a).any(1)
        contains_b=(tri==b).any(1)
        if edge_lengths[i]>.001 or (contains_a&contains_b).sum()!=2:
            raise ValueError(f"Unrepairable source triangle near {vertices[zero[0]].mean(0)}")
        adjacent_a=set(tri[contains_a].ravel())-{a,b}
        adjacent_b=set(tri[contains_b].ravel())-{a,b}
        if len(adjacent_a&adjacent_b)!=2:
            raise ValueError("A sliver edge cannot be collapsed without changing connectivity")
        pos[a]=(pos[a]+pos[b])*.5
        tri=tri[~(contains_a&contains_b)]
        tri[tri==b]=a
        changed+=1
    raise ValueError("Too many source slivers to safely repair")


def clip_surface(pos,tri,axis,value,keep_below,offset=None):
    """Cut real triangles at a common plane with a shared vertex per edge."""
    signed=(pos[:,axis]-value)*(1 if keep_below else -1)
    if offset is not None:
        signed-=offset
    signed[np.abs(signed)<1e-10]=0
    kept=signed<=0
    status=kept[tri]
    untouched=tri[status.all(axis=1)]
    mixed=tri[status.any(axis=1)&~status.all(axis=1)]
    vertices=list(pos)
    edge_ids={}
    border=[]
    for corners in mixed:
        ring=[]
        for a,b in zip(corners,np.roll(corners,-1)):
            if kept[a]:
                ring.append(a)
            if kept[a]!=kept[b]:
                key=tuple(sorted((a,b)))
                if signed[a]==0:
                    crossing=a
                elif signed[b]==0:
                    crossing=b
                else:
                    if key not in edge_ids:
                        t=signed[a]/(signed[a]-signed[b])
                        p=pos[a]+t*(pos[b]-pos[a])
                        edge_ids[key]=len(vertices)
                        vertices.append(p)
                    crossing=edge_ids[key]
                ring.append(crossing)
        ring=list(dict.fromkeys(ring))
        for i in range(1,len(ring)-1):
            border.append([ring[0],ring[i],ring[i+1]])
    if border:
        untouched=np.vstack((untouched,border))
    return compact(np.asarray(vertices),untouched)


def remap(values,original,target):
    result=np.interp(values,original,target)
    for i,j,mask in [(0,1,values<original[0]),(-1,-2,values>original[-1])]:
        result[mask]=target[i]+(values[mask]-original[i])*(target[j]-target[i])/(original[j]-original[i])
    return result


def source_frame(raw,cfg):
    axes=cfg.get("axes",[1,2,3])
    p=raw[:,np.abs(axes)-1]*np.sign(axes)
    low,high=p.min(0),p.max(0)
    center=np.asarray(cfg.get("source_origin",[(low[0]+high[0])*.5,low[1],(low[2]+high[2])*.5]))
    scale=cfg.get("scale",1.436/(high[1]-low[1]))
    return (p-center)*scale,center,scale


def align(p,cfg):
    """Apply measured length and joint-centering changes only; keep the sculpt."""
    p=p.copy()
    x,y,z=p.T.copy()
    ya=np.asarray(cfg.get("height_anchors",[[0,0],[1.436,1.436]]))
    p[:,1]=remap(y,ya[:,0],ya[:,1])
    global_depth=cfg.get("depth_shift",-.035)
    p[:,2]+=global_depth
    for side in (-1,1):
        profile=np.asarray(cfg.get("arm_anchors",{}).get(str(side),
            [[.12,.12,0,0],[.386,.386,0,0],[.639,.639,0,0]]))
        if np.any(np.diff(profile[:,0])<=0):
            raise ValueError("Arm source landmarks must progress from shoulder to wrist")
        limb=side*x
        blend=smoothstep(.043,.223,limb)*smoothstep(1.197,1.272,p[:,1])
        p[:,0]+=side*(remap(limb,profile[:,0],profile[:,1])-limb)*blend
        p[:,1]+=np.interp(limb,profile[:,0],profile[:,2])*blend
        p[:,2]+=np.interp(limb,profile[:,0],profile[:,3])*blend
    if "leg_anchors" in cfg:
        profile=np.asarray(cfg["leg_anchors"])
        side=np.tanh(x/.024)
        height=p[:,1].copy()
        p[:,0]+=side*np.interp(height,profile[:,0],profile[:,1])
        p[:,2]+=np.interp(height,profile[:,0],profile[:,2])
    return p


def restore_forearms(source, fitted):
    """Fit each authored forearm by similarity and taper into the two rig joints."""
    for side in (-1, 1):
        distance = side * fitted[:, 0]
        core = (distance > .422) & (distance < .577)
        original = source[core] - source[core].mean(0)
        target = fitted[core] - fitted[core].mean(0)
        u, singular, vt = np.linalg.svd(original.T @ target)
        rotation = u @ vt
        if np.linalg.det(rotation) <= 0:
            raise ValueError("Forearm correspondence reflects the source")
        scale = singular.sum() / np.sum(original**2)
        restored = (source - source[core].mean(0)) @ rotation * scale + fitted[core].mean(0)
        gain = smoothstep(.386, .422, distance) * (1 - smoothstep(.577, .615, distance))
        fitted += gain[:, None] * (restored - fitted)


def cut_ring(p,f,axis,value,side=0):
    candidates=[r for r in loops(p,f)
                if np.max(np.abs(p[r,axis]-value))<6e-5
                and (not side or side*p[r,0].mean()>.02)]
    if len(candidates)!=1:
        raise ValueError(f"Expected one socket on plane {axis}={value} (side {side}), got {[len(c) for c in candidates]}")
    return candidates[0]


def match_socket(pos,src,dst,axis,direction,source_count,profiled=False,native_rim=False):
    """Blend the source cuff towards the donor cross-section without remeshing."""
    plane=pos[src,axis].mean()
    dims=[i for i in range(3) if i!=axis]
    a,b=pos[src][:,dims],pos[dst][:,dims]
    ca=(a.min(0)+a.max(0))*.5
    cb=(b.min(0)+b.max(0))*.5
    sizes=np.ptp(b,axis=0)/np.maximum(np.ptp(a,axis=0),1e-5)
    if np.any((sizes>.0)&((sizes<.50)|(sizes>2.05))):
        raise ValueError(f"Socket contours differ too much to join predictably: ratio {sizes}")
    propagation=.095 if profiled else .071 if axis==0 else .062
    if profiled:
        rim=a-ca
        sample=pos[:,dims]-ca
        angles=np.arctan2(rim[:,1],rim[:,0])
        local=np.arctan2(sample[:,1],sample[:,0])
        plane=np.interp(local,angles,pos[src,axis],period=2*np.pi)
    d=(pos[:,axis]-plane)*direction
    gain=1-smoothstep(0,propagation,d)
    interior=(d>=-1e-6)&(d<propagation)
    span=np.ptp(a,axis=0)
    near=(np.abs(pos[:,dims]-ca)<span*.94).all(1)
    if native_rim:
        radial=np.max(abs(pos[:,dims]-ca)/(span*.5),axis=1)
        near=radial<1.88
        interior=d<propagation
        gain*=1-smoothstep(1.05,1.88,radial)
    if profiled:
        radial=np.max(abs(pos[:,dims]-ca)/(span*.5),axis=1)
        gain*=1-smoothstep(1.0,1.82,radial)
        interior=d<propagation
        near=radial<1.82
    use=interior&near&(np.arange(len(pos))<source_count)
    use[src]=True
    gain[src]=1
    use[dst]=False
    # Keep the source cuff roughly 98% of the donor section across the small strip.
    shift=(pos[use][:,dims]-ca)*(np.clip(sizes,.53,1.65)*.98-1)+cb-ca
    pos[np.ix_(np.flatnonzero(use),dims)]+=shift*gain[use,None]
    return {"sizeRatio":sizes.tolist(),"centerShift":(cb-ca).tolist()}


def fill_opening(pos,ring):
    """Triangulate a small source hole in its own best-fit local plane."""
    xyz=pos[ring]-pos[ring].mean(0)
    _,_,basis=np.linalg.svd(xyz,full_matrices=False)
    xy=xyz@basis[:2].T
    cross=lambda a,b:a[0]*b[1]-a[1]*b[0]
    direction=np.sign(sum(cross(a,b) for a,b in zip(xy,np.roll(xy,-1,axis=0))))
    live=list(range(len(ring)))
    result=[]
    while len(live)>3:
        for i,b in enumerate(live):
            a,c=live[i-1],live[(i+1)%len(live)]
            if cross(xy[b]-xy[a],xy[c]-xy[b])*direction<=1e-12:
                continue
            inside=False
            for k in live:
                if k in (a,b,c):
                    continue
                inside=all(cross(xy[v]-xy[u],xy[k]-xy[u])*direction>1e-11
                           for u,v in ((a,b),(b,c),(c,a)))
                if inside:
                    break
            if not inside:
                result.append(ring[[a,b,c]])
                live.pop(i)
                break
        else:
            raise ValueError("Source hole boundary cannot be triangulated in its best-fit plane")
    result.append(ring[live])
    return result


def flatten_rim(pos,ring,axis,inward):
    """Square a slanted socket in place while keeping the complete source rim."""
    dims=[i for i in range(3) if i!=axis]
    rim=pos[ring][:,dims]
    center=(rim.min(0)+rim.max(0))*.5
    xy=pos[:,dims]-center
    angles=np.arctan2(xy[:,1],xy[:,0])
    boundary_angles=np.arctan2(rim[:,1]-center[1],rim[:,0]-center[0])
    trace=np.interp(angles,boundary_angles,pos[ring,axis],period=2*np.pi)
    plane=pos[ring,axis].mean()
    depth=(pos[:,axis]-trace)*inward
    radial=np.max(abs(xy)/np.maximum(np.ptp(rim,axis=0)*.5,1e-6),axis=1)
    gain=(1-smoothstep(.008,.040,depth))*(1-smoothstep(1.10,1.70,radial))
    gain[depth<-.020]=0
    pos[:,axis]+=(plane-trace)*gain
    pos[ring,axis]=plane


def clear_rolled_rim(pos,source_tri,source_count,ring,axis,inside,side):
    """Keep the whole cuff and bring its inward-rolled lip to the outside plane."""
    signs=inside*pos[:source_count,axis]
    if axis==1:
        signs=signs[pos[:source_count,0]*side>0]
    plane=signs.min()-.0005
    # A few native cuff rows turn inward. Geodesic distance from the authored
    # rim orders these rows even where both sides of that roll share coordinates.
    edge=np.unique(np.sort(source_tri[:,[0,1,1,2,2,0]].reshape(-1,2),axis=1),axis=0)
    graph={}
    lengths=np.linalg.norm(pos[edge[:,0]]-pos[edge[:,1]],axis=1)
    for (a,b),length in zip(edge,lengths):
        graph.setdefault(a,[]).append((b,length))
        graph.setdefault(b,[]).append((a,length))
    distances={i:0. for i in ring}
    queue=[(0.,i) for i in ring]
    heapq.heapify(queue)
    while queue:
        d,a=heapq.heappop(queue)
        if d>distances[a]:
            continue
        for b,length in graph[a]:
            candidate=d+length
            if candidate<.019 and candidate<distances.get(b,np.inf):
                distances[b]=candidate
                heapq.heappush(queue,(candidate,b))
    ids=np.array(list(distances))
    distance=np.array(list(distances.values()))
    correction=1-smoothstep(.008,.019,distance)
    existing=inside*pos[ids,axis]
    pos[ids,axis]=inside*(existing+correction*(plane+.74*distance-existing))
    pos[ring,axis]=plane*inside


def fair_cuff_radius(pos,source_tri,source_count,source_ring,donor_ring,axis,inside,side):
    """Fair the native cuff against the actual tangent envelope of the mating part."""
    dims=[i for i in range(3) if i!=axis]
    donor=pos[donor_ring][:,dims]
    source_plane=inside*pos[source_ring,axis].mean()
    donor_plane=inside*pos[donor_ring,axis].mean()
    inner_plane=source_plane+.025
    edges=np.unique(np.sort(source_tri[:,[0,1,1,2,2,0]].reshape(-1,2),axis=1),axis=0)
    a,b=pos[edges[:,0]],pos[edges[:,1]]
    av,bv=a[:,axis]*inside,b[:,axis]*inside
    hit=((av<=inner_plane)&(bv>inner_plane))|((bv<=inner_plane)&(av>inner_plane))
    a,b,av,bv=a[hit],b[hit],av[hit],bv[hit]
    raw=a+(b-a)*((inner_plane-av)/(bv-av))[:,None]
    if axis==1:
        raw=raw[raw[:,0]*side>0]
    inner=raw[:,dims]
    center=lambda points:(points.min(0)+points.max(0))*.5
    donor_center,inner_center=center(donor),center(inner)
    dist=inside*pos[:source_count,axis]
    vertex=np.flatnonzero((dist>=source_plane-.0001)&(dist<inner_plane)&(pos[:source_count,0]*side>0))
    blend=((dist[vertex]-donor_plane)/(inner_plane-donor_plane)).clip(0,1)
    centers=donor_center+blend[:,None]*(inner_center-donor_center)
    radial=pos[vertex][:,dims]-centers
    theta=np.arctan2(radial[:,1],radial[:,0])
    r=np.linalg.norm(radial,axis=1)
    def contour(points,mid):
        rel=points-mid
        return np.interp(theta,np.arctan2(rel[:,1],rel[:,0]),np.linalg.norm(rel,axis=1),period=2*np.pi)
    guide=contour(donor,donor_center)*(1-blend)+contour(inner,inner_center)*blend
    influence=.92*(1-smoothstep(source_plane+.008,inner_plane,dist[vertex]))
    pos[np.ix_(vertex,dims)]+=radial*(influence*(guide-r)/np.maximum(r,1e-8))[:,None]


def build(source, config, output, blender):
    default_config={} if config is None else json.loads(config.read_text(encoding="utf-8-sig"))
    raw,f,fbx_info,polygon_ids=load_surface(source,blender)
    is_edited=source.suffix.lower()==".blend"
    _,_,initial_scale=source_frame(raw,default_config)
    tolerance=default_config.get("weld_tolerance",2e-6)/initial_scale
    if is_edited:
        raw,f,source_triangle_ids=welded(raw,f,tolerance,face_map=True)
    else:
        raw,f=welded(raw,f,tolerance)
    labels,groups=component_labels(len(raw),f)
    largest=max(range(len(groups)),key=lambda i: len(groups[i]))
    retained=labels[f[:,0]]==largest
    source_report={"vertices":len(raw),"triangles":len(f),"componentSizes":sorted((len(k) for k in groups),reverse=True),
                   "removedDetachedTriangles":int((~retained).sum()),"orientationAxes":default_config.get("axes",[1,2,3]),
                   "nativeMeshes":fbx_info}
    raw,f=compact(raw,f[retained])
    p,center,scale=source_frame(raw,default_config)
    source_report.update(sourceOrigin=center.tolist(),sourceScale=scale)
    source_positions = p
    p=align(p,default_config)
    p,f,repairs=repair_zero_triangles(p,f)
    source_report["collapsedNumericalSlivers"]=repairs
    if is_edited and (repairs or not retained.all() or len(f)!=len(polygon_ids)):
        raise ValueError("Edited Blender source must preserve every native triangle")
    d,df,_=read_mesh(STYLIZED,"StudioBody")
    d,df=welded(d,df,2e-6)
    if output is None:
        np.savez(source.with_name("probe.npz"),pos=p,tri=f)
        print(json.dumps({**source_report,"bounds":[p.min(0).tolist(),p.max(0).tolist()]},indent=2))
        return

    wrist=default_config.get("wrist_cuts",[.624,.635])
    ankle=default_config.get("ankle_cuts",[.120,.110])
    neck_cut=default_config.get("neck_cut",1.417)
    native_rims=default_config.get("native_extremity_rims",False)
    if not native_rims:
        for axis,value,keep_below in [(0,wrist[0],True),(0,-wrist[0],False),(1,ankle[0],False)]:
            p,f=clip_surface(p,f,axis,value,keep_below)
    scope=default_config.get("neck_scope")
    if neck_cut is not None:
        collar_scope=.35*smoothstep(*(scope or (.073,.145)),abs(p[:,0]))
        p,f=clip_surface(p,f,1,neck_cut,True,offset=collar_scope)
    source_rings=list(loops(p,f))
    natural_collar=[r for r in source_rings if abs(p[r,0]).max()<.095 and p[r,1].min()>1.32]
    if neck_cut is not None and scope is None:
        collar_ring=cut_ring(p,f,1,neck_cut)
    elif len(natural_collar)==1:
        collar_ring=natural_collar[0]
    else:
        raise ValueError(f"Expected a single local collar, found {len(natural_collar)}")
    def natural_extremity(axis,side):
        rings=[r for r in source_rings if p[r,0].mean()*side>.02]
        candidates=[r for r in rings if abs(p[r,0]).mean()>.45] if axis==0 else [
            r for r in rings if p[r,1].max()<.20]
        if len(candidates)!=1:
            raise ValueError(f"Expected one native extremity rim on axis {axis}, side {side}")
        return candidates[0]

    wrists=[natural_extremity(0,s) if native_rims else cut_ring(p,f,0,s*wrist[0]) for s in (1,-1)]
    ankles=[natural_extremity(1,s) if native_rims else cut_ring(p,f,1,ankle[0],s) for s in (1,-1)]
    if native_rims:
        for i,side in enumerate((1,-1)):
            flatten_rim(p,wrists[i],0,-side)
            flatten_rim(p,ankles[i],1,1)
    expected=[collar_ring,*wrists,*ankles]
    repairs=[]
    for ring in source_rings:
        if any(np.array_equal(ring,r) for r in expected):
            continue
        at_knee=.30<p[ring,1].mean()<.57
        if not (default_config.get("repair_knee_holes") and at_knee and
                len(ring)<40 and np.ptp(p[ring],axis=0).max()<.10):
            raise ValueError(f"P2 source has an unsupported {len(ring)}-vertex opening at {p[ring].mean(0)}")
        repairs+=fill_opening(p,ring)
    cut_source_vertices=len(p)
    parts=[f]
    origins=[np.ones(len(f),dtype=np.uint8)]
    sockets={}
    repair_faces=0
    if repairs:
        p,repairs=refine_pelvis(p,repairs,cut_source_vertices)
        repair_faces=len(repairs)
        parts.append(np.asarray(repairs))
        origins.append(np.zeros(len(repairs),dtype=np.uint8))

    def append_surface(positions,triangles,origin):
        nonlocal p
        index=len(p)
        p=np.vstack((p,positions))
        parts.append(triangles+index)
        origins.append(np.full(len(triangles),origin,dtype=np.uint8))
        return index

    def sew(a,b,axis):
        faces=zipper(p,a,b,axis)
        parts.append(faces)
        origins.append(np.zeros(len(faces),dtype=np.uint8))

    raw_hands=default_config.get("raw_stylized_hands",False)
    chains=[]
    if raw_hands:
        native_hands=np.load(RAW_STYLIZED)
        guide=Glb(STYLIZED)
        world=world_transforms(guide.doc["nodes"])
        wrist_pivots={n["name"].split("/")[-1]:world[i][:3,3]
                      for i,n in enumerate(guide.doc["nodes"]) if n.get("name","").split("/")[-1] in ("Hand_L","Hand_R")}
    for index,side in enumerate((1,-1)):
        if raw_hands:
            real,rf,digit_chains=source_hand(native_hands["pos"],native_hands["tri"],side,wrist_pivots[("Hand_L","Hand_R")[index]])
            real,rf=welded(real,rf,2e-6)
            hand,hf=clip_surface(real,rf,0,side*wrist[1],side<0)
            chains.append(digit_chains)
        else:
            hand,hf=clip_surface(d,df,0,side*wrist[1],side<0)
        hr=cut_ring(hand,hf,0,side*wrist[1])
        dest=hr+append_surface(hand,hf,2)
        src=expected[1+index]
        sockets[f"wrist_{side:+d}"]=match_socket(p,src,dest,0,-side,cut_source_vertices,native_rim=native_rims)
        if native_rims:
            clear_rolled_rim(p,f,cut_source_vertices,src,0,-side,side)
            fair_cuff_radius(p,f,cut_source_vertices,src,dest,0,-side,side)
        sew(src,dest,0)
    if is_edited and native_rims:
        restore_forearms(source_positions, p[:cut_source_vertices])
    feet,ff=clip_surface(d,df,1,ankle[1],True)
    feet_rings=[cut_ring(feet,ff,1,ankle[1],side) for side in (1,-1)]
    start=append_surface(feet,ff,3)
    for index,side in enumerate((1,-1)):
        src=expected[3+index]
        dest=feet_rings[index]+start
        sockets[f"ankle_{side:+d}"]=match_socket(p,src,dest,1,1,cut_source_vertices,native_rim=native_rims)
        if native_rims:
            clear_rolled_rim(p,f,cut_source_vertices,src,1,1,side)
            fair_cuff_radius(p,f,cut_source_vertices,src,dest,1,1,side)
        sew(src,dest,1)

    comparisons=json.loads(COLLAR_MAP.read_text(encoding="utf-8-sig"))["seamVertices"]
    ordered=dict((row["head"],row["body"]) for row in comparisons)
    target,_,_=read_mesh(COLLAR_GUIDE,"StudioBody")
    head_ids=np.array(list(ordered))
    collar=target[list(ordered.values())]
    neck=np.arange(len(p),len(p)+len(collar))
    p=np.concatenate((p,collar))
    if default_config.get("adjust_neck",True):
        sockets["neck"]=match_socket(p,expected[0],neck,1,-1,cut_source_vertices,profiled=neck_cut is None)
    else:
        sockets["neck"]={"adjustedSourceVertices":False,"usedNativeOpening":neck_cut is None}
    sew(expected[0],neck,1)
    faces,_=orient(np.concatenate(parts),0)
    check=list(loops(p,faces))
    if len(check)!=1 or set(check[0])!=set(neck):
        raise ValueError("The only open boundary must be the mating Kestern neck")
    pts=p[faces]
    areas=np.linalg.norm(np.cross(pts[:,1]-pts[:,0],pts[:,2]-pts[:,0]),axis=1)
    if np.any(areas<=1e-11):
        bad=np.flatnonzero(areas<=1e-11)
        raise ValueError(f"Mesh has {len(bad)} degenerate triangles; first at {pts[bad[0]].mean(axis=0)}")
    origin=np.concatenate(origins)
    mapping={}
    if is_edited:
        if not np.array_equal(np.sort(faces[origin==1],axis=1),np.sort(f,axis=1)):
            raise ValueError("The finished sculpt face rows no longer match the welded native triangles")
        source_poly=np.full(len(faces),-1,dtype=np.int32)
        source_tri=np.full(len(faces),-1,dtype=np.int64)
        source_poly[origin==1]=polygon_ids[source_triangle_ids]
        source_tri[origin==1]=source_triangle_ids
        mapping={"source_polygon_id":source_poly,"source_triangle_id":source_tri}
        source_report["originalFaceMap"]={"polygonId":"source_polygon_id","loopTriangleId":"source_triangle_id",
                                           "nonSourceValue":-1,"nativeCoordinateWeldTolerance":tolerance}
    if chains:
        mapping["hand_chains"]=np.stack(chains)
    np.savez_compressed(output,pos=p,tri=faces,origin=origin,neck=neck,head_ids=head_ids,**mapping)
    source_key="editedBlenderSource" if source.suffix.lower()==".blend" else "generatedSource"
    surface_label="Edited Blender sculpt" if source.suffix.lower()==".blend" else "P2 sculpt"
    report={source_key:{"path":str(source),"sha256":sha(source),**source_report},
            "extremitySource":{"path":str(STYLIZED),"sha256":sha(STYLIZED)},
            "neckSource":{"path":str(COLLAR_GUIDE),"sha256":sha(COLLAR_GUIDE)},
            "registration":default_config,"sockets":sockets,
            "triangles":{key:int((origin==i).sum()) for i,key in enumerate(("reconstructed stitch",surface_label,"Stylized hands","Stylized feet"))},
            "vertices":len(p),"openNeckVertices":len(neck),"kneeRepairTriangles":repair_faces,
            "sourceRimVertices":[len(r) for r in expected]}
    if chains:
        report["handSource"]={"originalFbxSha256":str(native_hands["source_sha256"]),
                              "registration":"Uniform scale and rigid orientation per side; no vertex warp",
                              "digitCenterlines":"hand_chains, ordered left then right"}
    output.with_name("geometry-provenance.json").write_text(json.dumps(report,indent=2)+"\n",encoding="utf-8")
    print(json.dumps(report,indent=2))


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input",type=Path,default=WORK/"tripo.glb")
    parser.add_argument("--config",type=Path)
    parser.add_argument("--output",type=Path)
    parser.add_argument("--blender",type=Path,default=BLENDER)
    parser.add_argument("--probe",action="store_true")
    args=parser.parse_args()
    build(args.input,args.config,None if args.probe else args.output or args.input.with_name("body.npz"),args.blender)
