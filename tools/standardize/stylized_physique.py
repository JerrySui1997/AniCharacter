"""Register the donor body cage to the measured studio silhouette and rest skeleton."""
import numpy as np
from fit_physique import ease, section_curve

def sections(pos,faces,y):
 tri=pos[faces]; h=tri[:,:,1]
 tri=tri[(h.min(1)<y)&(h.max(1)>=y)]
 edge=tri[:,[1,2,0]];valid=(tri[:,:,1]<y)!=(edge[:,:,1]<y)
 a,b=tri[valid],edge[valid]
 hit=(a+(b-a)*((y-a[:,1])/(b[:,1]-a[:,1]))[:,None])[:,[0,2]]
 if not len(hit):return []
 unique,inv=np.unique(np.round(hit,6),axis=0,return_inverse=True)
 adjacency=[[] for _ in unique]
 for i,j in inv.reshape(-1,2):
  adjacency[i].append(j);adjacency[j].append(i)
 left=set(range(len(unique)));rings=[]
 while left:
  island=[left.pop()]
  for k in island:
   for n in adjacency[k]:
    if n in left: left.remove(n);island.append(n)
  rings.append(unique[island])
 return sorted(rings,key=lambda r:np.ptp(r[:,0])*np.ptp(r[:,1]),reverse=True)


def arm_membership(p, faces):
    # Below the armpit the arms are separate connected islands, even alongside
    # the waist. Propagate these labels through the shoulder on the welded cage.
    _,ids=np.unique(np.round(p,5),axis=0,return_inverse=True)
    ids=ids.ravel()
    reps=np.zeros((ids.max()+1,3));reps[ids]=p
    edges=np.unique(np.sort(ids[faces[:,[0,1,1,2,2,0]]].reshape(-1,2),axis=1),axis=0)
    adj=[[] for _ in reps]
    for a,b in edges:
        adj[a].append(b);adj[b].append(a)
    left=set(np.flatnonzero(reps[:,1]<1.292))
    arms=np.zeros(len(reps),bool)
    while left:
        group=[left.pop()]
        for a in group:
            for b in adj[a]:
                if b in left: left.remove(b);group.append(b)
        if abs(np.median(reps[group,0]))>.22: arms[group]=True
    pinned=((reps[:,1]<1.20)|(np.abs(reps[:,0])<.070)|
            ((reps[:,1]<1.291)&(~arms)&(np.abs(reps[:,0])<.128))|(np.abs(reps[:,0])>.195))
    boundary=np.where(reps[:,1]<1.292,arms.astype(float),ease(.075,.19,np.abs(reps[:,0])))
    weights=boundary.copy()
    start,end=np.vstack([edges,edges[:,::-1]]).T
    conductance=1/np.maximum(np.linalg.norm(reps[start]-reps[end],axis=1),.002)
    totals=np.bincount(start,conductance,minlength=len(reps))
    for _ in range(230):
        smooth=np.bincount(start,conductance*weights[end],minlength=len(reps))/np.maximum(totals,1e-8)
        weights=np.where(pinned,boundary,.45*weights+.55*smooth)
    return weights[ids]


def fit_body(pos, faces, target, target_faces, joints, preserve_source=False):
    p=pos[:,[0,2,1]]*[1,1,-1]*17.67
    p[:,1]-=p[:,1].min()
    arm=arm_membership(p,faces)
    y=p[:,1]
    # Sole, ankle, patella, crotch, pelvis, waist, chest, shoulder and neck.
    vertical=[(0,0),(.065,.065),(.473,.479),(.850,.895),(.978,.992),
              (1.14,1.17),(1.273,1.304),(1.383,1.382),(1.45,1.44)]
    aligned=y if preserve_source else np.interp(y,*np.array(vertical).T)
    trunk=p.copy();trunk[:,1]=aligned
    side=np.where(p[:,0]>=0,1.,-1.)
    stations=[]
    for height in [.11,.17,.23,.30,.36,.415,.47,.53,.61,.69,.76,.81,.825,.88,.93,.98,1.04,1.095,1.145,1.19,1.23,1.255,1.275,1.292]:
        level=np.interp(height,*np.array(vertical).T)
        bounds=[]
        for cloud,tris,h in [(p,faces,height),(target,target_faces,level)]:
            rings=sections(cloud,tris,h)
            ring=next(r for r in rings if r[:,0].max()>.015 and abs(r[:,0].mean())<.28)
            low,high=ring.min(0),ring.max(0)
            # On the pelvis use a single central contour, on legs one per side.
            bounds.append(((high+low)/2,(high-low)/2))
        (ca,ra),(cb,rb)=bounds
        if height>.84:ca[0]=cb[0]=0
        ratio=np.ones(2) if preserve_source else np.clip(rb/ra,.68,1.35)
        stations.append([height,*ca,*(cb-ca),*ratio])
    # Below the ankle rotate/translate the entire authored foot as a unit.
    stations.insert(0,[.065,*stations[0][1:5],1.,1.])
    stations.extend([[1.335,0,-.063,0,.036,1. if preserve_source else .92,1. if preserve_source else 1.05],[1.40,0,-.09,0,.046,1. if preserve_source else .91,1. if preserve_source else .95]])
    cx,cz,dx,dz,sx,sz=section_curve(y,stations)
    # Across the groin the two separate thigh centres converge continuously.
    sign=side*np.minimum(np.abs(p[:,0])/.025,1)
    if preserve_source:
        trunk[:,2]+=.036
    else:
        trunk[:,0]=(p[:,0]-sign*cx)*sx+sign*(cx+dx)
        trunk[:,2]=(p[:,2]-cz)*sz+cz+dz
    for s,suffix in [(1,'L'),(-1,'R')]:
        src=np.array([[.135,1.383,-.088],[.01814176*17.67,.0652311*17.67,-.0057367*17.67],
                      [.02414902*17.67,.05442231*17.67,-.00259549*17.67]])
        src[:,0]*=s
        dest=np.array([joints[k+'_'+suffix][1] for k in ['Upperarm','Lowerarm','Hand']])
        q=p.copy()
        along=(p-src[1])@((src[2]-src[1])/np.linalg.norm(src[2]-src[1]))
        mapped=[]
        for i in (0,1):
            a=src[i+1]-src[i]; b=dest[i+1]-dest[i]
            u=a/np.linalg.norm(a); v=b/np.linalg.norm(b)
            k=np.cross(u,v); K=np.array([[0,-k[2],k[1]],[k[2],0,-k[0]],[-k[1],k[0],0]])
            R=np.eye(3)+K+K@K/(1+u@v)
            t=(p-src[i])@u
            mapped.append(dest[i]+t[:,None]*b/np.linalg.norm(a)+((p-src[i])-t[:,None]*u)@R.T*(1. if preserve_source else .86))
        mix=ease(-.045,.045,along)[:,None]
        q=mapped[0]*(1-mix)+mapped[1]*mix
        w=(arm*(side==s))[:,None]
        trunk=trunk*(1-w)+q*w
    if preserve_source:
        return trunk
    # The original armhole is lower and wider than the studio reference. Match
    # this transition separately from the pelvis-to-ribcage section envelope.
    x,y,z=trunk.T.copy()
    core=1-ease(.117,.181,np.abs(x))
    width,depth=section_curve(y,[(1.265,1.,1.),(1.28,1.,1.),(1.30,.945,.99),
                                 (1.31,.898,.993),(1.32,.85,.97),(1.335,.82,.895),
                                 (1.35,.85,.84),(1.372,.94,.87),(1.405,1.,1.)])
    trunk[:,0]+=core*x*(width-1)
    trunk[:,2]+=core*(z+.035)*(depth-1)

    # Fit transverse arm sections to the same armature without applying these
    # corrections to the ribcage underneath. Align the local axis as well as
    # the two radii so elbows and wrists bend through the authored pivots.
    samples=[]
    for xlevel in [.15,.17,.19,.22,.25,.29,.34,.385,.43,.48,.53,.575,.60]:
        profiles=[]
        for cloud,tris in [(trunk,faces),(target,target_faces)]:
            rings=sections(cloud[:,[1,0,2]],tris,xlevel)
            ring=next(r for r in rings if r[:,0].min()>1.23)
            profiles.append(((ring.max(0)+ring.min(0))/2,np.ptp(ring,axis=0)))
        (center,size),(goal,span)=profiles
        samples.append([xlevel,*center,*(goal-center),*np.clip(span/size,.7,1.25)])
    lateral=np.abs(trunk[:,0])
    cy,cz,dy,dz,sy,sz=section_curve(lateral,samples)
    strength=ease(.125,.188,lateral)*ease(1.238,1.313,trunk[:,1])*(1-ease(.59,.642,lateral))
    trunk[:,1]+=strength*((trunk[:,1]-cy)*(sy-1)+dy)
    trunk[:,2]+=strength*((trunk[:,2]-cz)*(sz-1)+dz)
    return trunk
