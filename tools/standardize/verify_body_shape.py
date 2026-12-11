"""Independently verify a body-shape edit preserved the native Lan skin."""
import argparse
import json
from pathlib import Path
import numpy as np
from face_glb import Glb
from verify_head_pose import named, role, pose_world
from attach_head import world_transforms
from normalize_models import skin_matrices, weighted_positions, weights_values

CACHE=Path('.cache/standardize/groza-physique')

def body(path):
    g=Glb(path)
    node=g.doc['nodes'][named(g.doc,'StudioBody',True)]
    primitive,=g.doc['meshes'][node['mesh']]['primitives']
    skin=g.doc['skins'][node['skin']]
    return g,node,primitive,skin

def access(g,p,key):
    return g.read(p['attributes'][key])

def referenced(g,skin):
    return [g.doc['nodes'][i]['name'] for i in skin['joints']]

def triangles(points,index):
    a,b,c=np.moveaxis(points[index],1,0)
    return np.cross(b-a,c-a)

def triangle_metrics(old,new,index):
    n0,n1=triangles(old,index),triangles(new,index)
    a0,a1=np.linalg.norm(n0,axis=1),np.linalg.norm(n1,axis=1)
    # Keep genuine triangles, excluding degenerate source seams where area is zero.
    active=a0>1e-10
    flipped=np.einsum('ij,ij->i',n0,n1)<=0
    ratio=a1[active]/a0[active]
    out=dict(triangles=len(index),original_degenerate=int((~active).sum()),
             new_degenerate=int((active & (a1<=1e-10)).sum()),
             reversed_against_original=int((active & flipped).sum()),
             area_ratio_p01=float(np.quantile(ratio,.01)),area_ratio_p99=float(np.quantile(ratio,.99)),
             min_area_ratio=float(ratio.min()),max_area_ratio=float(ratio.max()))
    assert out['new_degenerate']==0
    return out

def active_weight(groups,indices,weights,labels):
    # Sum multiple native hand/finger or foot influences on an indexed vertex.
    selected=np.array([any(token in name.lower() for token in labels) for name in groups])
    return (weights*selected[indices]).sum(axis=1)

def displacement_metrics(delta, mask):
    length=np.linalg.norm(delta[mask],axis=1)
    assert len(length), 'Empty region'
    return {'vertices':len(length),'peak_mm':float(length.max()*1000),'rms_mm':float(np.sqrt(np.mean(length**2))*1000)}

def compare(prior,candidate,seam):
    g0,n0,p0,s0=body(prior)
    g1,n1,p1,s1=body(candidate)
    assert referenced(g0,s0)==referenced(g1,s1), 'Joint order/name changed'
    for channel in ('TEXCOORD_0','JOINTS_0','WEIGHTS_0'):
        assert np.array_equal(access(g0,p0,channel),access(g1,p1,channel)),channel
    old_idx=g0.read(p0['indices']).reshape(-1,3)
    new_idx=g1.read(p1['indices']).reshape(-1,3)
    assert np.array_equal(old_idx,new_idx), 'Face connectivity changed'
    x0=access(g0,p0,'POSITION').astype(np.float64)
    x1=access(g1,p1,'POSITION').astype(np.float64)
    assert x0.shape==x1.shape and np.isfinite(x1).all()
    assert np.all(old_idx<len(x0))
    # Rig topology and world rest transform are checked independently of poses.
    t0=world_transforms(g0.doc['nodes'])
    t1=world_transforms(g1.doc['nodes'])
    assert np.array_equal(np.asarray(t0)[s0['joints']],np.asarray(t1)[s1['joints']]), 'Bone rest transform changed'
    assert np.array_equal(g0.read(s0['inverseBindMatrices']),g1.read(s1['inverseBindMatrices'])), 'Inverse bind changed'
    normals=access(g1,p1,'NORMAL')
    assert np.isfinite(normals).all()
    assert np.max(np.abs(np.linalg.norm(normals,axis=1)-1))<.001
    joints=access(g0,p0,'JOINTS_0')
    weights=weights_values(g0,p0['attributes']['WEIGHTS_0'])
    assert joints.max()<len(s0['joints']) and np.min(weights)>=0
    assert np.max(np.abs(weights.sum(axis=1)-1))<1e-6
    labels=referenced(g0,s0)
    delta=x1-x0
    result={'vertices':len(x0),'changed':int((np.linalg.norm(delta,axis=1)>1e-7).sum()),
            'weights_sum_error_max':float(np.max(np.abs(weights.sum(axis=1)-1))),
            'rest_geometry':triangle_metrics(x0,x1,old_idx),'deformation':{'all':displacement_metrics(delta,np.ones(len(x0),bool))}}
    assert result['rest_geometry']['reversed_against_original']==0
    assert result['changed']>200
    seam_ids=[p['body'] for p in seam['seamVertices']]
    mask=np.zeros(len(x0),dtype=bool)
    mask[seam_ids]=True
    hand=active_weight(labels,joints,weights,('hand','thumb','index','middle','ring','little'))
    foot=active_weight(labels,joints,weights,('foot','toe'))
    regions={'collar':mask,'hands':hand>=.995,'feet':foot>=.995,
             'hand_socket':(hand>.25)&(hand<.95),'foot_socket':(foot>.25)&(foot<.95)}
    exact={
        'distal_fingers':np.abs(x0[:,0])>=.644,
        'grounded_feet':x0[:,1]<=.075,
        'central_collar':(x0[:,1]>=1.404)&(np.abs(x0[:,0])<=.042),
    }
    for name,region in {**regions,**exact}.items():
        result['deformation'][name]=displacement_metrics(delta,region)
    assert all(result['deformation'][k]['peak_mm']==0 for k in exact)
    assert result['deformation']['collar']['peak_mm']<=.005
    assert result['deformation']['hands']['peak_mm']<=.30
    assert result['deformation']['feet']['peak_mm']<=.30

    pose_sets={
        'rest':[],
        'both arms with elbow bends':[('leftUpperArm',2,-30),('leftLowerArm',1,65),
                                      ('rightUpperArm',2,34),('rightLowerArm',1,-53)],
        'left knee with hip flexion':[('leftUpperLeg',0,33),('leftLowerLeg',0,-73),('leftFoot',0,18)],
        'right knee with hip abduction':[('rightUpperLeg',2,16),('rightLowerLeg',0,-62),('rightFoot',0,14)],
        'hip and torso twist':[('hips',1,24),('chest',2,-18),('rightUpperLeg',0,24),('leftUpperLeg',0,-18)],
    }
    result['poses']={}
    for label,pose in pose_sets.items():
        mats=[]
        pos=[]
        for g,n,p,x in [(g0,n0,p0,x0),(g1,n1,p1,x1)]:
            rot=[(role(g.doc,n),axis,angle) for n,axis,angle in pose]
            m=skin_matrices(g,pose_world(g.doc,rot),n['skin'])
            mats.append(m)
            pos.append(weighted_positions(g,p['attributes'],x,m)[0])
        assert np.array_equal(*mats), 'Actual skin pose transforms differ'
        # Translation cancels in the old-versus-new skin delta. Evaluate only the weighted linear part.
        blended=np.einsum('nv,nvij->nij',weights,mats[0][joints,:3,:3])/weights.sum(axis=1)[:,None,None]
        expected=np.einsum('nij,nj->ni',blended,delta)
        error=np.linalg.norm(pos[1]-pos[0]-expected,axis=1)
        movement=np.linalg.norm(pos[1]-x1,axis=1)
        row=triangle_metrics(*pos,old_idx)
        row.update(error_mm=float(error.max()*1000),peak_motion_mm=float(movement.max()*1000),
                   protected={k:displacement_metrics(pos[1]-pos[0],regions[k])
                              for k in ('collar','hands','feet')})
        assert row['reversed_against_original']==0
        assert row['error_mm']<.0001
        assert row['protected']['collar']['peak_mm']<=.005
        assert all(row['protected'][k]['peak_mm']<=.30 for k in ('hands','feet'))
        if pose:
            assert row['peak_motion_mm']>50, label
        result['poses'][label]=row
    return result

if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--prior',type=Path,default=Path('.cache/standardize/body-compare/Lan-fitted.glb'))
    cli.add_argument('--candidate',type=Path,default=CACHE/'Lan-studio.glb')
    cli.add_argument('--seam',type=Path,default=Path('.cache/standardize/body-compare/Lan-fit.json'))
    cli.add_argument('--json',type=Path,default=CACHE/'rest-pose-regression.json')
    args=cli.parse_args()
    details=compare(args.prior,args.candidate,json.loads(args.seam.read_text(encoding='utf-8-sig')))
    args.json.write_text(json.dumps(details,indent=2),encoding='utf-8')
    print(json.dumps(details,indent=2))


