"""Repair the user-provided Groza lower skin in the local Studio frame.

Run from the project root with numpy installed:
  python tools/standardize/groza_lower.py
"""
import argparse
from collections import deque
from pathlib import Path

import numpy as np

from face_glb import Glb
from fit_native_body import loops

WORK = Path(".cache/standardize/groza-base")
ANKLE_CUT = .112
WAIST = 1.085


def read_mesh(path, name):
    g = Glb(path)
    n = next(n for n in g.doc["nodes"] if n.get("name") == name and "mesh" in n)
    parts = g.doc["meshes"][n["mesh"]]["primitives"]
    pos = [g.read(p["attributes"]["POSITION"]).astype(float) for p in parts]
    uv = np.concatenate([g.read(p["attributes"]["TEXCOORD_0"])
                         if "TEXCOORD_0" in p["attributes"] else np.zeros((len(x),2))
                         for p,x in zip(parts,pos)])
    tri = np.concatenate([g.read(p["indices"]).reshape(-1,3).astype(int)+offset
                          for p,offset in zip(parts,np.cumsum([0]+[len(x) for x in pos[:-1]]))])
    return np.concatenate(pos), tri, uv


def compact(pos, tri):
    ids, index = np.unique(tri,return_inverse=True)
    return pos[ids], index.reshape(tri.shape)


def clip(pos, tri, uv, height, above):
    sign = 1 if above else -1
    allowed = (pos[:,1]-height)*sign >= 0
    points = list(pos)
    cuts = {}
    faces = []
    textures = []
    for face in tri:
        if allowed[face].all():
            faces.append(face.tolist())
            textures.append(uv[face])
        elif allowed[face].any():
            polygon = []
            values = []
            for a,b in zip(face,np.roll(face,-1)):
                if allowed[a]:
                    polygon.append(a)
                    values.append(uv[a])
                if allowed[a] != allowed[b]:
                    key = tuple(sorted((a,b)))
                    t = (height-pos[a,1])/(pos[b,1]-pos[a,1])
                    if key not in cuts:
                        cuts[key] = len(points)
                        points.append(pos[a]+t*(pos[b]-pos[a]))
                    polygon.append(cuts[key])
                    values.append(uv[a]+t*(uv[b]-uv[a]))
            for i in range(1,len(polygon)-1):
                faces.append([polygon[0],polygon[i],polygon[i+1]])
                textures.append([values[0],values[i],values[i+1]])
    return np.asarray(points), np.asarray(faces), np.asarray(textures)


def weld(pos, tri, texture):
    _, reps, inv = np.unique(np.round(pos*1.e5),axis=0,return_index=True,return_inverse=True)
    pos = pos[reps]
    tri = inv[tri]
    keep = ((tri[:,0]!=tri[:,1])&(tri[:,1]!=tri[:,2])&(tri[:,0]!=tri[:,2]))
    pos,tri = compact(pos,tri[keep])
    return pos,tri,texture[keep]


def remap_skin(pos):
    p = pos.copy()
    source_y = [.04760,.12510,.5910,.9926,1.020,1.120,1.130]
    target_y = [0,.0599,.4793,.9324,.960,WAIST,WAIST+.011]
    p[:,1] = np.interp(pos[:,1],source_y,target_y)
    # Align the joint centers without flattening the original calf and thigh contours.
    # Keep the limb's pivot inside the thigh without adding the full rig-width
    # delta to its outer silhouette at the crotch.
    shift_x = np.interp(pos[:,1],[.1251,.5910,.9926,1.02,1.12],[-.0023,-.0048,.016,.004,0])
    shift_z = np.interp(pos[:,1],[.1251,.5910,.9926,1.02,1.125],
                        [-.0362,-.0367,-.0556,-.043,-.050])
    p[:,0] += np.sign(pos[:,0])*shift_x
    p[:,2] += shift_z
    return p


def ring_order(ring, pos, center=None):
    xz = pos[ring][:,[0,2]]
    if center is None:
        center = (xz.min(0)+xz.max(0))/2
    rel = xz-center
    theta = np.arctan2(rel[:,1],rel[:,0])%(2*np.pi)
    order = np.argsort(theta)
    return ring[order],theta[order]


def bridge(a,b,p,center=None):
    a,ta = ring_order(np.asarray(a),p,center)
    b,tb = ring_order(np.asarray(b),p,center)
    i=j=0
    fill=[]
    while i<len(a) or j<len(b):
        da = ta[(i+1)%len(a)] + (2*np.pi if i+1==len(a) else 0) if i<len(a) else np.inf
        db = tb[(j+1)%len(b)] + (2*np.pi if j+1==len(b) else 0) if j<len(b) else np.inf
        ia,ib = a[i%len(a)],b[j%len(b)]
        if da<db:
            fill.append([ia,a[(i+1)%len(a)],ib])
            i+=1
        else:
            fill.append([ia,b[(j+1)%len(b)],ib])
            j+=1
    return fill


def orient(tri, first_source_face):
    edges={}
    for i,face in enumerate(tri):
        for a,b in zip(face,np.roll(face,-1)):
            edges.setdefault(tuple(sorted((a,b))),[]).append((i,a<b))
    adjacency=[[] for _ in tri]
    for uses in edges.values():
        if len(uses)>2:
            raise ValueError("Patch introduced a nonmanifold edge")
        if len(uses)==2:
            (a,oa),(b,ob)=uses
            adjacency[a].append((b,oa==ob))
            adjacency[b].append((a,oa==ob))
    reverse={first_source_face:False}
    queue=deque(reverse)
    while queue:
        a=queue.popleft()
        for b,flipped in adjacency[a]:
            state=reverse[a]^flipped
            if b not in reverse:
                reverse[b]=state
                queue.append(b)
            elif reverse[b]!=state:
                raise ValueError("Patch introduced contradictory winding")
    if len(reverse)!=len(tri):
        raise ValueError(f"Disconnected lower-body patch: {len(tri)-len(reverse)} triangles")
    flips=np.array([reverse[i] for i in range(len(tri))])
    tri=tri.copy()
    tri[flips]=tri[flips][:,[0,2,1]]
    return tri,flips


def refine_pelvis(points, patch, fixed_count):
    """Add vertices inside the repaired seat while keeping its authored rims."""
    vertices=list(points)
    patch=np.asarray(patch)
    edges=np.sort(np.concatenate((patch[:,[0,1]],patch[:,[1,2]],patch[:,[2,0]])),axis=1)
    edges,count=np.unique(edges,axis=0,return_counts=True)
    midpoints={}
    for a,b in edges[count==2]:
        midpoints[a,b]=len(vertices)
        vertices.append((points[a]+points[b])*.5)
    triangles=[]
    for face in patch:
        ring=[]
        for a,b in zip(face,np.roll(face,-1)):
            ring.append(a)
            edge=tuple(sorted((a,b)))
            if edge in midpoints:
                ring.append(midpoints[edge])
        center=len(vertices)
        vertices.append(points[face].mean(axis=0))
        triangles.extend([a,b,center] for a,b in zip(ring,np.roll(ring,-1)))
    vertices=np.asarray(vertices)
    adjacency=[set() for _ in vertices]
    for face in triangles:
        for a in face:
            adjacency[a].update(i for i in face if i!=a)
    moving=[i for i in range(fixed_count,len(vertices)) if adjacency[i]]
    for _ in range(7):
        means=np.array([vertices[list(adjacency[i])].mean(axis=0) for i in moving])
        vertices[moving]=vertices[moving]*.58+means*.42
    return vertices,triangles


def cross_sections(points, triangles, heights):
    edges=np.unique(np.sort(triangles[:,[0,1,1,2,2,0]].reshape(-1,2),axis=1),axis=0)
    a,b=points[edges[:,0]],points[edges[:,1]]
    dy=b[:,1]-a[:,1]
    for height in heights:
        hit=((a[:,1]<=height)&(b[:,1]>height))|((b[:,1]<=height)&(a[:,1]>height))
        t=(height-a[hit,1])/dy[hit]
        yield a[hit]+t[:,None]*(b[hit]-a[hit])


def smoothstep(lo,hi,values):
    t=np.clip((values-lo)/(hi-lo),0,1)
    return t*t*(3-2*t)


def fair_lower_surface(points, triangles):
    """Remove the clothing boundary imprint and relax the completed hip rings."""
    points=points.copy()
    x,y,_=points.T.copy()
    # Recover the de-banded contour from exact plane sections of the intact
    # opposite thigh. Transfer only a bounded side-specific cross-section warp.
    affected=np.flatnonzero((x<-.001)&(y>.674)&(y<.884))
    donor=triangles[(x[triangles]>.001).all(1)]
    heights,inverse=np.unique(y[affected],return_inverse=True)
    for k,section in enumerate(cross_sections(points,donor,heights)):
        if len(section)<8:
            continue
        ring=section[:,[0,2]]
        center=(ring.min(0)+ring.max(0))/2
        relative=ring-center
        theta=np.arctan2(relative[:,1],relative[:,0])
        radius=np.linalg.norm(relative,axis=1)
        order=np.argsort(theta)
        ids=affected[inverse==k]
        actual=points[ids][:,[0,2]]*[-1,1]
        rel=actual-center
        angle=np.arctan2(rel[:,1],rel[:,0])
        target_radius=np.interp(angle,theta[order],radius[order],period=2*np.pi)
        length=np.linalg.norm(rel,axis=1)
        delta=np.clip(target_radius-length,-.014,.014)
        gain=smoothstep(.675,.719,y[ids])*(1-smoothstep(.844,.882,y[ids]))
        points[np.ix_(ids,[0,2])]+=(gain*delta/np.maximum(length,1e-8))[:,None]*rel*[-1,1]

    # Smooth the exterior height profile before relaxing the nearby surface.
    # This targets the lateral corner caused by the originally separate panels.
    heights=np.linspace(.795,1.075,141)
    width=np.array([np.max(np.abs(section[:,0])) for section in cross_sections(points,triangles,heights)])
    offsets=np.arange(-21,22)*np.diff(heights)[0]
    kernel=np.exp(-.5*(offsets/.022)**2);kernel/=kernel.sum()
    desired=np.convolve(np.pad(width,(21,21),mode="edge"),kernel,mode="valid")
    local=np.interp(y,heights,width)
    lateral=smoothstep(.69,.94,abs(points[:,0])/np.maximum(local,.001))
    band=smoothstep(.815,.875,y)*(1-smoothstep(.987,1.050,y))
    points[:,0]+=np.sign(points[:,0])*np.interp(y,heights,desired-width)*lateral*band

    edges=np.unique(np.sort(triangles[:,[0,1,1,2,2,0]].reshape(-1,2),axis=1),axis=0)
    a,b=np.vstack((edges,edges[:,::-1])).T
    conductance=1/np.maximum(np.linalg.norm(points[a]-points[b],axis=1),.005)
    total=np.bincount(a,conductance,minlength=len(points))
    hip=smoothstep(.831,.877,y)*(1-smoothstep(.985,1.066,y))
    thigh=.50*smoothstep(.677,.712,y)*(1-smoothstep(.843,.899,y))
    blend=np.maximum(hip,thigh)[:,None]
    for gain in (.57,-.35)*9:
        means=np.zeros_like(points)
        np.add.at(means,a,points[b]*conductance[:,None])
        points+=gain*blend*(means/np.maximum(total[:,None],1e-12)-points)
    return points


def build(source, feet):
    v,f,uv = read_mesh(source,"Skin")
    f=f[v[f,1].max(axis=1)<1.15]
    v,f,t = clip(remap_skin(v),f,uv,ANKLE_CUT,True)
    # Flatten the authored upper pelvis boundary without slicing into its skin.
    v,f,t=weld(v,f,t)
    source_loops=list(loops(v,f))
    waist=max(source_loops,key=lambda r:v[r,1].mean())
    v[waist,1]=WAIST
    upper=np.array([v[r,1].mean() for r in source_loops])
    pelvis=source_loops[np.argmin(abs(upper-.955))]
    ankle=[r for r in source_loops if abs(v[r,1].mean()-ANKLE_CUT)<1e-6]
    neg=sorted([r for r in source_loops if -.18<v[r,0].mean()<-.02 and
                .68<v[r,1].mean()<.86],key=lambda r:v[r,1].mean())
    assert len(neg)==4 and len(ankle)==2, [(len(r),v[r].mean(0)) for r in source_loops]
    thigh=[min([r for r in source_loops if sign*v[r,0].mean()>.025],
               key=lambda r:abs(v[r,1].mean()-.913)) for sign in (1,-1)]

    p,q,s=read_mesh(feet,"StudioBody")
    p,q,s=clip(p,q,s,ANKLE_CUT,False)
    p,q,s=weld(p,q,s)
    feet_rings=list(loops(p,q))
    if len(feet_rings)!=2:
        raise ValueError("Expected two fitted feet at ankle cut")
    edits=bridge(neg[0],neg[1],v)+bridge(neg[2],neg[3],v)
    count=len(v)
    points=np.concatenate((v,p))
    for ring in ankle:
        sign=np.sign(v[ring,0].mean())
        foot=next(r for r in feet_rings if p[r,0].mean()*sign>0)
        base=points[count+foot]
        target=points[ring]
        dims=[0,2]
        pcenter=(base.min(0)+base.max(0))/2
        tcenter=(target.min(0)+target.max(0))/2
        spread=np.ptp(target,axis=0)[dims]/np.ptp(base,axis=0)[dims]
        side=(points[count:,0]*sign)>0
        blend=np.clip((points[count:,1]-.054)/(ANKLE_CUT-.054),0,1)*side
        blend=blend*blend*(3-2*blend)
        foot_positions=points[count:][:,dims]
        change=(foot_positions-pcenter[dims])*(spread-1)+tcenter[dims]-pcenter[dims]
        points[count:,dims]+=change*blend[:,None]
        # Identical-height rims still require a nonzero narrow stitching strip.
        points[count+foot,1]-=.005
        edits+=bridge(ring,foot+count,points,tcenter[dims])

    # Form the bifurcation by dividing the bottom pelvis ring at its two
    # midline points and sharing the reconstructed center curve between legs.
    pel=v[pelvis]
    ids=[np.argmin(abs(pel[:,0])+np.where(sign*pel[:,2]>sign*pel[:,2].mean(),0,1))
         for sign in (1,-1)]
    first,last=sorted(ids)
    halves=(pelvis[first:last+1],np.r_[pelvis[last:],pelvis[:first+1]])
    front,back=pelvis[first],pelvis[last]
    u=np.linspace(0,1,11)[1:-1]
    ridge=points[front]*(1-u[:,None])+points[back]*u[:,None]
    ridge[:,0]=0
    ridge[:,1]-=.083*np.sin(np.pi*u)**.8
    indices=np.arange(len(points),len(points)+len(ridge))
    anchor_count=len(points)
    points=np.concatenate((points,ridge))
    crotch=[]
    for leg in thigh:
        sign=np.sign(v[leg,0].mean())
        half=next(h for h in halves if v[h,0].mean()*sign>0)
        side=np.r_[half,indices]
        crotch+=bridge(leg,side,points)
    points,crotch=refine_pelvis(points,crotch,anchor_count)
    edits+=crotch

    used=[waist,pelvis,*ankle,*neg,*thigh]
    for ring in source_loops:
        if not any(np.array_equal(ring,r) for r in used):
            if len(ring)>8:
                raise ValueError(f"Unrepaired original hole: {len(ring)} vertices")
            edits += [[ring[0],ring[i],ring[i+1]] for i in range(1,len(ring)-1)]
    tri=np.vstack((f,q+count,np.asarray(edits)))
    origin=np.r_[np.ones(len(f),dtype=np.uint8),np.zeros(len(q)+len(edits),dtype=np.uint8)]
    points=fair_lower_surface(points,tri)
    patch_uv=points[np.asarray(edits)]
    patch_uv=np.stack(((np.arctan2(patch_uv[:,:,2]+.035,patch_uv[:,:,0])/(2*np.pi)+1)%1,
                       patch_uv[:,:,1]/WAIST),axis=2)
    texture=np.concatenate((t,s,patch_uv))
    tri,flip=orient(tri,0)
    texture[flip]=texture[flip][:,[0,2,1]]
    rims=list(loops(points,tri))
    if len(rims)!=1 or not np.allclose(points[rims[0],1],WAIST):
        raise ValueError(f"Lost single waist rim: {[len(r) for r in rims]}")
    tri_points=points[tri]
    area=np.linalg.norm(np.cross(tri_points[:,1]-tri_points[:,0],tri_points[:,2]-tri_points[:,0]),axis=1)
    if not np.all(area>1e-11):
        raise ValueError(f"{(area<=1e-11).sum()} degenerate faces")
    return points,tri,origin,texture,rims[0]


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--skin",type=Path,default=Path(".cache/mmd/groza.glb"))
    parser.add_argument("--feet",type=Path,default=Path(".cache/standardize/stylized-body/Stylized-fitted.glb"))
    parser.add_argument("--output",type=Path,default=WORK/"lower.npz")
    args=parser.parse_args()
    pos,tri,origin,uv,waist=build(args.skin,args.feet)
    args.output.parent.mkdir(parents=True,exist_ok=True)
    np.savez(args.output,pos=pos,tri=tri,origin=origin,uv=uv,waist=waist)
    print(f"{len(tri):,} triangles, {origin.sum():,} original skin, waist vertices {len(waist)}")
