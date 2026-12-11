"""Build the studio body from the selected Stylized Woman cage and the shared rig."""
from pathlib import Path
import json
import argparse
import numpy as np
from face_glb import Glb
from fit_native_body import loops, center_xz, angles, on_rays, zip_triangles, world_matrices
from fit_physique import ease
from stylized_hands import fit_hand
from stylized_physique import fit_body
from merge_body import append_array, compact

WORK=Path('.cache/standardize/stylized-body')
PROFILE=Path('.cache/standardize/groza-physique/Lan-studio.glb')
OLD_SEAM=Path('.cache/standardize/body-compare/Lan-fit.json')

def build(preserve_source=False):
    src=np.load(WORK/'source.npz')
    v=src['pos']; all_faces=src['tri']; mask=src['body_faces']; f=all_faces[mask]
    original=Glb(PROFILE)
    prim=original.doc['meshes'][0]['primitives'][0]
    a=prim['attributes']
    old=original.read(a['POSITION']).astype(float); old_f=original.read(prim['indices']).reshape(-1,3)
    old_w=original.read(a['WEIGHTS_0']);old_j=original.read(a['JOINTS_0'])
    old_norm=original.read(a['NORMAL']);old_color=original.read(a['COLOR_0'])
    nodes=original.doc['nodes'];world=world_matrices(nodes)[1]; skin=original.doc['skins'][0]
    joints={nodes[j]['extras']['originalName']:(i,world[j,:3,3]) for i,j in enumerate(skin['joints'])}
    p=fit_body(v,f,old,old_f,joints,preserve_source=preserve_source)
    hands=[]
    for side in (1,-1):
        hand=fit_hand(v,all_faces,side,old,joints)
        wrist,elbow=hand['source_wrist'],hand['source_elbow']
        direction=wrist-elbow;along=(v-wrist)@direction/(direction@direction)
        # Keep the hand and arm on the original continuous indexed surface.
        w=ease(-.30,-.035,along)*(side*v[:,0]>.017)*(np.linalg.norm(v-wrist,axis=1)<.0162)
        p+=w[:,None]*(hand['positions']-p)
        hands.append((hand,w))
    rim,=loops(v*18,f)
    pairs=json.loads(OLD_SEAM.read_text())['seamVertices']
    head_indices=list(dict.fromkeys(r['head'] for r in pairs))
    ref=np.array([next(r['body'] for r in pairs if r['head']==i) for i in head_indices])
    goal=old[ref]; ctr=center_xz(goal)
    goal=goal[np.argsort(angles(goal,ctr))]; order=np.argsort(angles(old[ref],ctr))
    ref=ref[order]; head_indices=np.array(head_indices)[order]
    # Ease the donor neck into the existing head's exact non-planar rim.
    base=p[rim].copy()
    sample=on_rays(goal,ctr,angles(base,center_xz(base)))
    sample[:,[0,2]]=ctr+1.22*(sample[:,[0,2]]-ctr);sample[:,1]-=.018
    dist=np.linalg.norm((v[:,None,:]-v[rim][None,:,:])*17.67,axis=2)
    kernel=np.exp(-(dist/.040)**2)
    shift=np.linalg.solve(kernel[rim]+np.eye(len(rim))*1e-9,sample-base)
    p+=kernel@shift;p[rim]=sample
    js=np.zeros((len(v),4),'<u2');ws=np.zeros((len(v),4),float)
    used=np.unique(f)
    # Project the existing rig to the new surface; keep near-touching thighs
    # independent. Finger chains use the donor landmarks in fit_hand instead.
    for block in np.array_split(used, max(1,len(used)//80)):
        b=p[block]
        dist2=np.maximum(np.sum(b*b,axis=1)[:,None]+(old*old).sum(1)-2*b@old.T,0.)
        dist2+=((b[:,1,None]<.85)&(b[:,0,None]*old[:,0]<0))*.20
        near=np.argpartition(dist2,12,axis=1)[:,:12]
        d=np.take_along_axis(dist2,near,axis=1)
        blend=1/(d+.000035)**1.5;blend/=blend.sum(1,keepdims=True)
        for i,k in enumerate(block):
            votes=np.bincount(old_j[near[i]].ravel(),weights=(old_w[near[i]]*blend[i,:,None]).ravel(),minlength=len(joints))
            chosen=np.argsort(-votes)[:4];js[k]=chosen;ws[k]=votes[chosen]/votes[chosen].sum()
    # The original weighted guide is much denser than the donor cage. Diffuse
    # joint transitions along the actual connected cage before reducing to four
    # influences again. This keeps the inner thighs isolated across air gaps.
    _,weld=np.unique(np.round(v*18,6),axis=0,return_inverse=True)
    weld=weld.ravel()
    edges=np.unique(np.sort(weld[f[:,[0,1,1,2,2,0]]].reshape(-1,2),axis=1),axis=0)
    points=np.zeros((weld.max()+1,3));points[weld]=p
    dense=np.zeros((len(v),len(joints)))
    np.add.at(dense,(np.arange(len(v))[:,None],js),ws)
    shared=np.zeros((len(points),len(joints)));np.add.at(shared,weld,dense)
    shared/=np.maximum(shared.sum(1,keepdims=True),1e-12)
    a0,a1=np.vstack([edges,edges[:,::-1]]).T
    conductance=1/np.maximum(np.linalg.norm(points[a0]-points[a1],axis=1),.004)
    total=np.bincount(a0,conductance,minlength=len(points))
    x,y,_=points.T
    near_joint=np.maximum.reduce([np.exp(-((y-.905)/.115)**4),
                                  np.exp(-((y-.479)/.081)**4),
                                  np.exp(-((abs(x)-.386)/.080)**4)])
    gain=(.67*near_joint)[:,None]
    for _ in range(10):
        smooth=np.zeros_like(shared);np.add.at(smooth,a0,shared[a1]*conductance[:,None])
        shared=shared*(1-gain)+gain*smooth/np.maximum(total[:,None],1e-12)
    js=np.argsort(-shared[weld],axis=1)[:,:4].astype('<u2')
    ws=np.take_along_axis(shared[weld],js,axis=1)
    ws/=np.maximum(ws.sum(1,keepdims=True),1e-12)
    for hand,w in hands:
        for i in np.flatnonzero(w>0):
            v0=np.r_[ws[i]*(1-w[i]),hand['weights'][i]*w[i]]
            votes=np.bincount(np.r_[js[i],hand['joint_ids'][i]],weights=v0,minlength=len(joints))
            ids=np.argsort(-votes)[:4];js[i]=ids;ws[i]=votes[ids]/votes[ids].sum()
    # Split by corner UV only after positioning and weighting to keep the UV
    # islands exactly coincident during animation.
    uv=src['uv'][mask]
    key=np.c_[f.ravel(),uv.reshape(-1,2)]
    unique,inv=np.unique(key,axis=0,return_inverse=True)
    logical=unique[:,0].astype(int)
    ind=inv.reshape(-1,3); uv=unique[:,1:].copy()
    lower=np.arange(len(logical),len(logical)+len(rim))
    upper=np.arange(lower[-1]+1,lower[-1]+1+len(ref))
    logical=np.r_[logical,rim]
    pos=np.vstack([p[logical],goal]); js=np.vstack([js[logical],old_j[ref]]);ws=np.vstack([ws[logical],old_w[ref]])
    # Give the added collar its own UV strip.
    uv[:,1]*=.965
    collar_uv=np.r_[angles(p[rim],ctr),angles(goal,ctr)]/(2*np.pi)
    uv=np.vstack([uv,np.c_[collar_uv,np.r_[np.full(len(rim),.975),np.full(len(ref),.995)]]])
    bridge=np.array(list(zip_triangles(lower.tolist(),upper.tolist(),pos,ctr)))
    seam=[dict(body=int(i),head=int(j)) for i,j in zip(upper,head_indices)]
    clones={}
    for tri in bridge:
        if np.ptp(uv[tri,0])>.5:
            for col,i in enumerate(tri):
                if uv[i,0]<.5:
                    if i not in clones:
                        clones[i]=len(pos);pos=np.vstack([pos,pos[i]]);js=np.vstack([js,js[i]]);ws=np.vstack([ws,ws[i]]);uv=np.vstack([uv,uv[i]+[1,0]])
                    tri[col]=clones[i]
    seam+= [dict(body=clones[i['body']],head=i['head']) for i in seam if i['body'] in clones]
    uv[lower[0]:,0]/=max(1,uv[lower[0]:,0].max())
    ind=np.vstack([ind,bridge]); tri=pos[ind]
    fn=np.cross(tri[:,1]-tri[:,0],tri[:,2]-tri[:,0])
    _,weld=np.unique(np.round(pos,6),axis=0,return_inverse=True);weld=weld.ravel()
    norm=np.zeros((weld.max()+1,3))
    for col in range(3):np.add.at(norm,weld[ind[:,col]],fn)
    norm=norm[weld];norm/=np.maximum(np.linalg.norm(norm,axis=1,keepdims=True),1e-15)
    def lighting(n):
        dot=n@[-.36,.62,.698]
        lit=.74*ease(-.27,.59,dot)+.26*np.clip(.48+.52*dot,0,1)
        low=np.array([.69,.549,.517]);return low+(np.array([1.018,1,.997])-low)*lit[:,None]
    albedo=np.median((old_color/lighting(old_norm))[(old[:,1]>.8)&(old[:,1]<1.33)],axis=0)
    color=np.clip(albedo*lighting(norm),0,1)
    # Reproduce the head's painted ring color in the upper neck gradient.
    near=(((pos[:,None]-goal[None])**2).sum(2)).argmin(1)
    mix=ease(1.355,1.417,pos[:,1])*(1-ease(.038,.09,abs(pos[:,0])))
    color+=(old_color[ref[near]]-color)*mix[:,None]
    for row in seam:
        k=np.flatnonzero(head_indices==row['head'])[0];i=row['body']
        norm[i]=old_norm[ref[k]];color[i]=old_color[ref[k]]
    for key,values,ctype,typ in [('POSITION',pos,5126,'VEC3'),('NORMAL',norm,5126,'VEC3'),('TEXCOORD_0',uv,5126,'VEC2'),('COLOR_0',color,5126,'VEC3'),('JOINTS_0',js,5123,'VEC4'),('WEIGHTS_0',ws,5126,'VEC4')]:
        vals=values.astype('<u2' if ctype==5123 else '<f4')
        a[key]=append_array(original,vals,ctype,typ);access=original.doc['accessors'][a[key]]
        original.doc['bufferViews'][access['bufferView']]['target']=34962
        if key=='POSITION':access.update(min=vals.min(0).tolist(),max=vals.max(0).tolist())
    prim['indices']=append_array(original,ind.astype('<u4').ravel(),5125,'SCALAR')
    original.doc['bufferViews'][original.doc['accessors'][prim['indices']]['bufferView']]['target']=34963
    ex=original.doc['asset']['extras']
    ex['aniBody'].update(source='Stylized Woman',rigSource='Lan',fit='Stylized Woman cage fitted to shared skeleton and Kestern neck')
    ex['aniBody']['physique'].update(id='stylized-groza-v1',geometrySource='Stylized Woman',regions=['torso','arms','hands','legs','feet'])
    ex['partCredits'][0]['source']['changes']='Used the Lan skeleton and body surface as rig and proportion guides.'
    ex['partCredits'].append({'source':{'name':'Stylized Woman','original':'Stylized-Basemesh-Woman.fbx','sourceSha256':str(src['source_sha256']),'url':'','license':'Local user-supplied mesh. Redistribution terms unverified.','changes':'Fitted the authored torso, arms, hands, legs and feet to the studio rig and shared head.'}})
    if preserve_source:
        ex['aniBody']['physique']['id']='stylized-original-v1'
        ex['aniBody']['fit']='Source proportions retained with shared skeleton and Kestern neck registration'
    compact(original);original.save(WORK/('Stylized-original.glb' if preserve_source else 'Stylized-fitted.glb'))
    (WORK/('Stylized-original-fit.json' if preserve_source else 'Stylized-fit.json')).write_text(json.dumps({'seamVertices':seam,'donorBodyFaces':int(len(f)),'collarFaces':int(len(bridge))},indent=2))
    print('Body vertices',len(pos),'donor triangles',len(f),'collar triangles',len(bridge),'normal min',np.linalg.norm(norm,axis=1).min())

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--original',action='store_true')
    build(parser.parse_args().original)
