"""Check that the original facial skin follows the replacement body through real poses."""
import argparse
import copy
import json
from pathlib import Path
import numpy as np
from attach_head import parents_of, world_transforms
from face_glb import Glb, NAMES, local_transform
from normalize_models import skin_matrices, weighted_positions

def named(doc, name, mesh=False):
    return next(i for i,n in enumerate(doc['nodes']) if n.get('name')==name and ('mesh' in n)==mesh)

def role(doc, value):
    return next(i for i,n in enumerate(doc['nodes']) if n.get('extras',{}).get('humanoidBone')==value)

def pose_world(doc, rotations):
    nodes=copy.deepcopy(doc['nodes'])
    for index, axis, degrees in rotations:
        θ=np.deg2rad(degrees)
        c,s=np.cos(θ),np.sin(θ)
        matrix=np.eye(4)
        a,b=(axis+1)%3,(axis+2)%3
        matrix[a,a]=matrix[b,b]=c
        matrix[a,b],matrix[b,a]=-s,s
        old=local_transform(nodes[index])
        for k in ('translation','rotation','scale'):
            nodes[index].pop(k,None)
        # Apply turn about the anatomically aligned axis in the bone's parent space.
        old_linear=old[:3,:3]
        rot=np.linalg.solve(old_linear,matrix[:3,:3]@old_linear)
        matrix[:3,:3]=rot
        nodes[index]['matrix']=(old@matrix).T.ravel().tolist()
    return world_transforms(nodes)

def skin_primitive(g,node,primitive,world,positions=None):
    attrs=primitive['attributes']
    pos=g.read(attrs['POSITION']) if positions is None else positions
    return weighted_positions(g,attrs,pos,skin_matrices(g,world,node['skin']))[0]

def shape_positions(g,primitive,mesh,meta,mix,expression):
    x=g.read(primitive['attributes']['POSITION']).astype(np.float64)
    names=mesh.get('extras',{}).get('targetNames',[])
    deltas={}
    for name,weight in mix.items():
        if name!='Kestern':
            deltas['Identity/'+name]=weight
            if expression:
                deltas[meta['correctives'][name][expression]]=weight
    if expression:
        deltas[meta['expressions'][expression]]=1
    for target,weight in deltas.items():
        x+=weight*g.read(primitive['targets'][names.index(target)]['POSITION'])
    return x

def verify(path,seam_manifest):
    g=Glb(path)
    doc=g.doc
    head=doc['nodes'][named(doc,'Head',True)]
    body=doc['nodes'][named(doc,'StudioBody',True)]
    head_mesh=doc['meshes'][head['mesh']]
    body_primitive=doc['meshes'][body['mesh']]['primitives'][0]
    face_primitive=head_mesh['primitives'][0]
    pairs=json.loads(seam_manifest.read_text(encoding='utf-8-sig'))['seamVertices']
    assert len({r['head'] for r in pairs})==14
    # Keep comparisons on the original indexed material primitives.
    head_indices=[r['head'] for r in pairs]
    body_indices=[r['body'] for r in pairs]
    skin=doc['skins'][head['skin']]
    skull=next(i for i in skin['joints'] if doc['nodes'][i]['name']=='DEF-spine.006')
    parents=parents_of(doc['nodes'])
    body_head,body_neck,body_chest=(role(doc,k) for k in ('head','neck','chest'))
    assert parents[skull]==body_head
    zero=world_transforms(doc['nodes'])
    pose_cases={
        'neutral':[],
        'head turn':[(body_head,1,42)],
        'head nod':[(body_head,0,-29)],
        'neck and chest':[(body_chest,2,13),(body_neck,1,24),(body_head,0,-17)],
    }
    meta=doc['asset'].get('extras',{}).get('aniStandard')
    identities=[({},None)]
    if meta:
        identities += [({n:1},None) for n in NAMES[1:]]
        identities += [({'Lan':.5,'Telimia':.5},'blink'),
                       ({'Cyber Girl':.5,'Audrey':.5},'aa'),
                       ({n:1/len(NAMES) for n in NAMES},'happy')]
    result={}
    for label,rotations in pose_cases.items():
        pose=pose_world(doc,rotations)
        skull_delta=pose[skull]@np.linalg.inv(zero[skull])
        body_ring=skin_primitive(g,body,body_primitive,pose)[body_indices]
        max_ring=0.
        max_eye_drift=0.
        for mix,expression in identities:
            for primitive in head_mesh['primitives']:
                x=shape_positions(g,primitive,head_mesh,meta,mix,expression)
                actual=skin_primitive(g,head,primitive,pose,x)
                material=doc['materials'][primitive['material']]['name']
                if material=='Face':
                    max_ring=max(max_ring,np.linalg.norm(actual[head_indices]-body_ring,axis=1).max())
                if material in ('Eyes','EyesHighlights','EyeTr','EyeBrows'):
                    neutral=skin_primitive(g,head,primitive,zero,x)
                    expected=neutral@skull_delta[:3,:3].T+skull_delta[:3,3]
                    max_eye_drift=max(max_eye_drift,np.linalg.norm(actual-expected,axis=1).max())
        result[label]={'max_seam_gap_m':max_ring,'max_eye_drift_from_skull_m':max_eye_drift}
        print(label,result[label])
        assert max_ring<.0004,(label,max_ring)
        assert max_eye_drift<.001,(label,max_eye_drift)
    print(len(pose_cases),'poses with',len(identities),'identity/expression states passed.')
    return result

if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('model',type=Path)
    cli.add_argument('seam_manifest',type=Path)
    cli.add_argument('--json',type=Path)
    opt=cli.parse_args()
    checks=verify(opt.model,opt.seam_manifest)
    if opt.json:
        opt.json.write_text(json.dumps(checks,indent=2),encoding='utf-8')

