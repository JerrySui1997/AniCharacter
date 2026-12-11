"""Sew the original Groza skin islands into a single editable body in Studio space."""
import argparse
import json
from pathlib import Path
import subprocess
import numpy as np

from groza_lower import WORK, compact, loops, orient, read_mesh


def chest():
    p, f, _ = read_mesh(Path('.cache/mmd/groza.glb'), 'Skin')
    p, inv = np.unique(p.round(6), axis=0, return_inverse=True)
    f = inv.ravel()[f]
    ring = next(r for r in loops(p, f) if len(r) == 107 and p[r, 1].min() > 1.1)
    keep = np.zeros(len(p), bool)
    keep[ring] = True
    while True:
        count = keep.sum()
        keep[f[keep[f].any(1)].ravel()] = True
        if count == keep.sum():
            break
    p, f = compact(p, f[keep[f].all(1)])
    x, y = p[:, 0].copy(), p[:, 1].copy()
    shoulder = np.clip((abs(x)-.08)/.04,0,1)*np.clip((y-1.34)/.03,0,1)
    scale_x = np.interp(abs(x), [0,.109496,.349127,.611753], [0,.124,.386,.641])
    p[:,0] += shoulder*(np.sign(x)*scale_x-x)
    p[:,1] = np.interp(y, [1.12,1.167,1.23,1.33,1.37,1.43,1.454,1.469],
                           [1.085,1.138,1.193,1.30,1.350075,1.410075,1.415,1.427])
    p[:,2] += (1-shoulder)*np.interp(y,[1.12,1.23,1.33,1.40,1.469],[-.05,-.05,-.045,-.029,-.021])
    return p, f


def contour(p, ring, center_z):
    """Cut a surveyed contour at the spine; retain overhangs at the bust."""
    q = p[ring]
    cut = np.argmin(abs(q[:,0])+np.where(q[:,2] < center_z,0.,1.))
    ring = np.roll(ring,-cut)
    def angles(ids):
        q = p[np.r_[ids,ids[:1]]]
        a = np.unwrap(np.arctan2(q[:,2]-center_z,q[:,0]))
        return a-a[0]
    if angles(ring)[-1] < 0:
        ring = np.r_[ring[:1], ring[:0:-1]]
    return ring, angles(ring)


def patch_abdomen(points, waist, chest_rim, blender):
    lower, a = contour(points, waist, -.022)
    upper, b = contour(points, chest_rim, -.012)
    scale = .086
    width = 2*np.pi*scale
    lo, hi = points[lower[0],1], points[upper[0],1]
    seam_y = np.linspace(lo,hi,max(3,round((hi-lo)/.013)+1))[1:-1]
    rail = np.column_stack((np.zeros(len(seam_y)),seam_y))
    floor = np.column_stack((a*scale,points[np.r_[lower,lower[:1]],1]))
    roof = np.column_stack((b*scale,points[np.r_[upper,upper[:1]],1]))
    boundary = np.vstack((floor, rail+[width,0], roof[::-1], rail[::-1]))
    n = len(boundary)
    # Staggered points fill the garment opening. The exact surveyed outlines
    # constrain the triangulation, including both folds below each breast.
    samples = []
    start = boundary
    delta = np.roll(boundary,-1,axis=0)-start
    for row,y in enumerate(np.arange(lo+.012,roof[:,1].max(),.012)):
        for u in np.arange(.007+(row%2)*.007,width,.014):
            pt = np.array([u,y])
            t = np.clip(((pt-start)*delta).sum(1)/(delta**2).sum(1),0,1)
            if np.linalg.norm(pt-start-t[:,None]*delta,axis=1).min()<.005:
                continue
            hit = ((start[:,1]>y) != ((start+delta)[:,1]>y))
            if np.count_nonzero(start[hit,0]+delta[hit,0]*(y-start[hit,1])/delta[hit,1] > u)%2:
                samples.append(pt)
    domain = np.vstack((boundary,samples))
    np.savez(WORK/'abdomen-domain.npz',points=domain,boundary=n)
    subprocess.run([str(blender),'--background','--factory-startup','--python-exit-code','1','--python',
                    str(Path(__file__).with_name('groza_torso_cdt.py')),'--',str(WORK)],check=True)
    tri = np.load(WORK/'abdomen-tri.npy')
    # Evaluate an elliptical guide through the waist and underbust stations.
    # Harmonic offsets match its surface to the measured Groza rims in XYZ.
    theta = domain[:,0]/scale-np.pi/2
    y = domain[:,1]
    levels = [1.085,1.13,1.167,1.205,1.24,1.29,1.32]
    rx = np.interp(y,levels,[.1,.086,.083,.089,.098,.106,.103])
    rz = np.interp(y,levels,[.071,.063,.060,.065,.076,.087,.089])
    cz = np.interp(y,levels,[-.025,-.024,-.024,-.02,-.018,-.015,-.015])
    rad = 1/np.sqrt((np.cos(theta)/rx)**2+(np.sin(theta)/rz)**2)
    guide = np.column_stack((np.cos(theta)*rad,y,cz+np.sin(theta)*rad))
    seam = np.column_stack([np.interp(seam_y,[lo,hi],points[[lower[0],upper[0]],i]) for i in range(3)])
    pos = np.vstack((points,seam))
    sid = np.arange(len(points),len(pos))
    ids = np.r_[lower,lower[0],sid,upper[0],upper[::-1],sid[::-1]]
    assert len(ids)==n
    offsets = np.zeros_like(guide)
    offsets[:n] = pos[ids]-guide[:n]
    edges = np.unique(np.sort(tri[:,[0,1,1,2,2,0]].reshape(-1,2),axis=1),axis=0)
    i,j = np.vstack((edges,edges[:,::-1])).T
    w = 1/np.maximum(np.linalg.norm(domain[i]-domain[j],axis=1),.003)**2
    total = np.bincount(i,w,minlength=len(domain))
    for _ in range(350):
        for axis in (0,2):
            smooth = np.bincount(i,w*offsets[j,axis],minlength=len(domain))
            offsets[n:,axis] = smooth[n:]/(total[n:]+95.)
    ids = np.r_[ids,np.arange(len(pos),len(pos)+len(domain)-n)]
    return np.vstack((pos,(guide+offsets)[n:])), ids[tri]


def zipper(pos, left, right, axis):
    """Join two ordered loops with the same winding, preserving every rim edge."""
    axes = [1,2] if axis==0 else [0,2]
    def angles(ring):
        q = pos[ring][:,axes]
        q = q-(q.max(0)+q.min(0))/2
        return np.arctan2(q[:,1],q[:,0])
    def ordered(ring):
        a = angles(ring)
        if np.unwrap(np.r_[a,a[:1]])[-1]<a[0]:
            ring=ring[::-1]
            a=angles(ring)
        k=np.argmin(abs(a))
        ring=np.roll(ring,-k)
        edge=np.linalg.norm(np.roll(pos[ring],-1,axis=0)-pos[ring],axis=1)
        return ring,np.cumsum(edge)/edge.sum()
    a,ta=ordered(left)
    b,tb=ordered(right)
    i=j=0
    faces=[]
    while i<len(a) or j<len(b):
        ia,ib=a[i%len(a)],b[j%len(b)]
        if j==len(b) or (i<len(a) and ta[i]<tb[j]):
            faces.append([ia,a[(i+1)%len(a)],ib])
            i+=1
        else:
            faces.append([ia,b[(j+1)%len(b)],ib])
            j+=1
    return np.asarray(faces)


def build(blender):
    p, f = chest()
    rings = list(loops(p,f))
    chest_rim = next(r for r in rings if len(r)==107)
    collar = next(r for r in rings if len(r)==26)
    shoulders = [r for r in rings if len(r)==16]
    tri=[f]
    origin=[np.ones(len(f),np.uint8)]
    def patch(t):
        tri.append(t)
        origin.append(np.zeros(len(t),np.uint8))
    for name in ('lower','arms','hands'):
        part=np.load(WORK/(name+'.npz'))
        offset=len(p)
        part_rims=[r+offset for r in loops(part['pos'],part['tri'])]
        p=np.vstack((p,part['pos']))
        tri.append(part['tri']+offset)
        origin.append(part['origin'])
        if name=='lower':
            p, t=patch_abdomen(p,part_rims[0],chest_rim,blender)
            patch(t)
        elif name=='arms':
            for shoulder in shoulders:
                proximal=min(part_rims,key=lambda r:np.linalg.norm(p[r].mean(0)-p[shoulder].mean(0)))
                patch(zipper(p,shoulder,proximal,0))
            wrists=[r for r in part_rims if abs(p[r,0].mean())>.5]
        else:
            for wrist in wrists:
                hand=min(part_rims,key=lambda r:abs(p[r,0].mean()-p[wrist,0].mean()))
                patch(zipper(p,wrist,hand,0))
    folder=Path('.cache/standardize/body-compare')
    pairs=json.loads((folder/'Lan-fit.json').read_text())['seamVertices']
    head_ids=list(dict.fromkeys(row['head'] for row in pairs))
    target,_,_=read_mesh(folder/'Lan-fitted.glb','StudioBody')
    targets=np.array([target[next(row['body'] for row in pairs if row['head']==k)] for k in head_ids])
    neck=np.arange(len(p),len(p)+len(targets))
    p=np.vstack((p,targets))
    patch(zipper(p,collar,neck,1))
    f,_=orient(np.vstack(tri),0)
    remain=list(loops(p,f))
    if len(remain)!=1 or set(remain[0])!=set(neck):
        raise ValueError('Body must have exactly the mating head rim')
    area=np.linalg.norm(np.cross(p[f[:,1]]-p[f[:,0]],p[f[:,2]]-p[f[:,0]]),axis=1)
    if area.min()<1e-11:
        raise ValueError(f'Degenerate triangles: {np.where(area<1e-11)}')
    np.savez_compressed(WORK/'body.npz',pos=p,tri=f,origin=np.concatenate(origin),neck=neck,head_ids=head_ids)
    print('Body vertices',len(p),'triangles',len(f),'Groza skin triangles',np.concatenate(origin).sum())


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--blender',required=True,type=Path)
    build(parser.parse_args().blender)
