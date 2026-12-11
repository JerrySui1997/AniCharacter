"""Register privately sourced full GLBs to a common Y-up, +Z-forward rest frame."""
import itertools
import json
from pathlib import Path
import numpy as np
from face_glb import Glb, NAMES, local_transform, WIDTHS
from provenance import credit, sha, source_path

BASE = Path('output/Kestern/Kestern.glb')
STAGING = Path('.cache/standardize/models')
OUT = Path('assets/local/standardized/models')
HEIGHT = 1.70
WIDTHS['MAT4'] = 16

NOTES = {
    'Kestern':['Preserves all eight clothed mesh nodes, original exported rig, textures and 64 native morph targets. Artist Blender shader is approximated in the existing portable Kestern carrier. The creator published a separate CC BY 4.0 Sketchfab edition. This carrier comes from the user-supplied Blender edition.'],
    'Mishu':['Visible authored rigged outfit only. Hidden shirt, pants, props, smoke and display stage remain in original Blender source. The file has one visible separate shoe; the left leg is retained as part of the source legs mesh. Control rig, drivers and Cycles shading are Blender-only; deform skin and native targets remain.'],
    'Cyber Girl':['Original full FBX is skinned and has no native face morphs. Original Unreal texture images are unavailable in this FBX copy; material factors, partitions, and original UVs remain. Modular body/head/garment labels refer to primitives of a single skinned mesh.'],
    'Audrey':['Default full Audrey FBX. Original outfit, skin and available stock base color maps are embedded; separate Suit variant and Unity toon settings/controllers are in the original package only.'],
    'Eri':['Default full Eri FBX with its weighted deformation rig. Available original base-color assets are embedded with portable materials. Optional cheek decal, source Unity toon effects, secondary shader maps and runtime animator/controller are outside this neutral GLB.'],
    'Kuchencier':['Artist Unity-package FBX preserves 33 native face morphs. Dressed body uses the authored Body_hide and leg meshes. The overlapping full Body_base remains in the archive. Original available color atlases embedded, without Unity toon/animator controls.'],
    'Lan':['Full dressed FBX with weighted body and original shape keys, including source boot adjustment at 0.54. Source atlas maps embedded where identified; stock Unity toon setup is omitted.'],
    'Telimia':['Original full GLB and rig with authored texture/material payload. No native shape targets. Body contains both face and body geometry. The separate official Sketchfab listing shows CC BY 4.0. The supplied archive edition is kept for private study.'],
}

CORE = ['hips','spine','chest','neck','head']
SIDED = ['Shoulder','UpperArm','LowerArm','Hand','UpperLeg','LowerLeg','Foot','Toes','Eye']
RIGIFY = (['DEF-spine','DEF-spine.001','DEF-spine.003','DEF-spine.004','DEF-spine.006'],
          ['DEF-shoulder.{s}','DEF-upper_arm.{s}','DEF-forearm.{s}','DEF-hand.{s}',
           'DEF-thigh.{s}','DEF-shin.{s}','DEF-foot.{s}','DEF-toe.{s}','DEF-eye.{s}'])
BOOTH = (['Hips','Spine','Chest','Neck','Head'],
         ['Shoulder_{s}','UpperArm_{s}','LowerArm_{s}','Hand_{s}','UpperLeg_{s}',
          'LowerLeg_{s}','Foot_{s}','Toe_{s}','Eye_{s}'])
RIGS = {
 'Kestern': RIGIFY,'Telimia': RIGIFY,'Audrey':BOOTH,'Lan':BOOTH,
 'Mishu': (['pelvis','spine_01','spine_04','neck_01','head'],
           ['clavicle_{s}','upperarm_{s}','lowerarm_{s}','hand_{s}','thigh_{s}','calf_{s}','foot_{s}','ball_{s}','eye_{s}']),
 'Cyber Girl': (['Spine','Spine1','Spine2','Neck','Head'],
                ['{s}Shoulder','{s}Arm','{s}ForeArm','{s}Hand','{s}UpLeg','{s}Leg','{s}Foot','{s}ToeBase','{s}Eye']),
 'Eri': (['Root_M','Spine1_M','Chest_M','Neck_M','Head_M'],
         ['Scapula_{s}','Shoulder_{s}','Elbow_{s}','Wrist_{s}','Hip_{s}','Knee_{s}','Ankle_{s}','Toes_{s}','Eye_{s}']),
 'Kuchencier': (['Hips','Spine','Chest','Neck','Head'],
                ['{s}_Shoulder','{s}_Arm','{s}_ForeArm','{s}_Hand','{s}_UpperLeg','{s}_LowerLeg','{s}_Foot','{s}_ToeBase','{s}_Eye1']),
}

def bone_roles(name,doc):
    active = {i for s in doc.get('skins',[]) for i in s['joints']}
    nodes = {doc['nodes'][i]['name'].casefold():i for i in active}
    center,limbs = RIGS[name]
    labels = dict(zip(CORE,center))
    if name=='Cyber Girl':
        # In this Mixamo FBX exporter the armature object takes the Hips name and the actual joint becomes Hips.001.
        hips=next((x for x in ['Hips','Hips.001'] if x.casefold() in nodes),None)
        if hips:
            labels.update(hips=hips,spine='Spine')
    for left,side in enumerate(('left','right')):
        short='LR'[left]
        if name in ('Cyber Girl','Kuchencier'):
            short=side.title()
        elif name=='Mishu':
            short=short.lower()
        labels.update((side+role, label.format(s=short)) for role,label in zip(SIDED,limbs))
    result={}
    for role,label in labels.items():
        idx=nodes.get(label.casefold())
        if idx is not None:
            doc['nodes'][idx].setdefault('extras',{})['humanoidBone']=role
            result[role]=idx
    return result

def world_transforms(doc):
    nodes=doc['nodes']
    parents={child:i for i,n in enumerate(nodes) for child in n.get('children',[])}
    matrices={}
    def get(i):
        if i not in matrices:
            matrix=local_transform(nodes[i])
            matrices[i]=get(parents[i])@matrix if i in parents else matrix
        return matrices[i]
    return [get(i) for i in range(len(nodes))]

def classify(name, node, mat):
    key=node.casefold()
    mk=mat.casefold()
    if name=='Cyber Girl':
        if 'inst7' in mk:
            return 'head'
        if 'hair' in mk:
            return 'hair'
        if 'cloth' in mk:
            return 'garment'
        if 'body' in mk:
            return 'body'
        return 'ambiguous'
    if name=='Telimia':
        if key=='body':
            return 'head' if mk=='material' else 'ambiguous'
        if key in ('nurbspath.007','nurbspath.009','nurbspath.016'):
            return 'hair'
        if key=='knife' or mk=='acc':
            return 'accessory'
        if key.startswith('clothb') or mk in ('clotha','clothb'):
            return 'garment'
        return 'ambiguous'
    if name=='Audrey' and key=='body':
        return 'head'
    if key in ('head','head_l','face','face1','m_face','m_cheek') or any(s in key for s in ('eye','mouth')):
        return 'head'
    if 'hair' in key or 'ponytail' in key:
        return 'hair'
    if any(s in key for s in ('necklace','earring','chain','bracelet','ribbon','komono','ceb')):
        return 'accessory'
    if any(s in key for s in ('cloth','dress','fur','shorts','glove','shoe','coat','knit','skirt','underwear','outer','jacket','boots')):
        return 'garment'
    if key=='leg' or any(s in key for s in ('body','mishu_arm','mishu_legs')):
        return 'body'
    return 'ambiguous'

def model_source(name):
    if name=='Kestern':
        return BASE
    if name=='Telimia':
        from zipfile import ZipFile
        target=STAGING/'Telimia/raw.glb'
        target.parent.mkdir(parents=True,exist_ok=True)
        with ZipFile(source_path(name)) as z:
            file=next(s for s in z.namelist() if s.endswith('charTelimia_007.glb'))
            target.write_bytes(z.read(file))
        return target
    return STAGING/name/'raw.glb'

def skin_matrices(g, worlds, skin):
    definition=g.doc['skins'][skin]
    joints=definition['joints']
    bind=g.read(definition['inverseBindMatrices']).reshape(-1,4,4).transpose(0,2,1)
    assert len(bind)==len(joints)
    return np.asarray([worlds[j] for j in joints])@bind

def weights_values(g,i):
    row=g.read(i)
    if g.doc['accessors'][i].get('normalized'):
        return row.astype(np.float64)/np.iinfo(row.dtype).max
    return row

def weighted_positions(g, attributes, x, matrices):
    count=len(x)
    blended=np.zeros((count,3))
    totals=np.zeros(count)
    x=np.c_[x,np.ones(count)]
    for layer in itertools.count():
        if 'JOINTS_'+str(layer) not in attributes:
            break
        joints=g.read(attributes['JOINTS_'+str(layer)])
        weights=weights_values(g,attributes['WEIGHTS_'+str(layer)])
        assert len(joints)==count and len(weights)==count
        assert joints.max()<len(matrices) and np.min(weights)>=0 and np.isfinite(weights).all()
        for ji in range(joints.shape[1]):
            transformed=np.einsum('ijk,ik->ij',matrices[joints[:,ji],:3,:],x)
            blended += transformed*weights[:,ji,None]
        totals += weights.sum(axis=1)
    assert np.all(totals>0), f'{(totals==0).sum()} vertices without skin weights'
    return blended/totals[:,None],float(np.max(np.abs(totals-1)))

def morph_positions(g,mesh,p,x):
    # Include any intentional source rest defaults, such as Lan's boot fit.
    for weight,target in zip(mesh.get('weights',[]),p.get('targets',[])):
        if weight==0 or 'POSITION' not in target:
            continue
        a=g.doc['accessors'][target['POSITION']]
        sparse=a.get('sparse')
        if 'bufferView' in a:
            x += g.read(target['POSITION'])*weight
        if sparse:
            i,v=sparse['indices'],sparse['values']
            kinds={5121:'u1',5123:'<u2',5125:'<u4'}
            ids=np.frombuffer(g.view(i['bufferView']),dtype=kinds[i['componentType']],
                              count=sparse['count'],offset=i.get('byteOffset',0))
            deltas=np.frombuffer(g.view(v['bufferView']),dtype='<f4',count=3*sparse['count'],
                                 offset=v.get('byteOffset',0)).reshape(-1,3)
            x[ids] += deltas*weight
    return x

def inspect(name,g,annotate=False):
    doc=g.doc
    worlds=world_transforms(doc)
    skins=[skin_matrices(g,worlds,i) for i in range(len(doc.get('skins',[])))]
    all_points=[]
    stats=[]
    roles=bone_roles(name,doc)
    material_slots={}
    for i,node in enumerate(doc['nodes']):
        if 'mesh' not in node:
            continue
        mesh=doc['meshes'][node['mesh']]
        row={'node':node.get('name',''), 'primitives':[],'skinned':'skin' in node}
        slots=set()
        for p in mesh['primitives']:
            mat=doc['materials'][p['material']]
            slot=classify(name,row['node'],mat.get('name',''))
            material_slots.setdefault(p['material'],set()).add(slot)
            slots.add(slot)
            a=p['attributes']
            pos=morph_positions(g,mesh,p,g.read(a['POSITION']).astype(np.float64))
            if 'skin' in node:
                assert 'WEIGHTS_0' in a
                pos,weight_error=weighted_positions(g,a,pos,skins[node['skin']])
            else:
                pos=pos@worlds[i][:3,:3].T+worlds[i][:3,3]
                weight_error=0
            assert np.isfinite(pos).all()
            count=g.doc['accessors'][p['indices']]['count'] if 'indices' in p else len(pos)
            assert p.get('mode',4)==4 and count>0 and count%3==0
            if 'indices' in p:
                assert int(g.read(p['indices']).max())<len(pos)
            all_points.append(pos)
            row['primitives'].append(dict(material=mat.get('name',''),slot=slot,triangles=count//3,vertices=len(pos),
                                         morphs=len(p.get('targets',[])),max_weight_sum_error=weight_error,
                                         embedded_base_color='baseColorTexture' in mat.get('pbrMetallicRoughness',{})))
        row['slot']=next(iter(slots)) if len(slots)==1 else 'mixed'
        if annotate:
            node.setdefault('extras',{})['partSlot']=row['slot']
            mesh.setdefault('extras',{})['primitivePartSlots']=[x['slot'] for x in row['primitives']]
        stats.append(row)
    if annotate:
        for mi,slots in material_slots.items():
            doc['materials'][mi].setdefault('extras',{})['partSlot']=next(iter(slots)) if len(slots)==1 else 'ambiguous'
    pos=np.vstack(all_points)
    lo,hi=pos.min(axis=0),pos.max(axis=0)
    return lo,hi,stats,roles,worlds

def normalize(name):
    path=model_source(name)
    g=Glb(path)
    lo,hi,stats,roles,worlds=inspect(name,g,True)
    # All staging assets are authored Y-up, +Z-facing after source format conversion.
    # The full-model rest registrator applies only uniform scale and horizontal-center/ground translation.
    # Center X on the rig's hips so asymmetric hair or accessories do not shift the character off origin.
    hips=worlds[roles['hips']][:3,3]
    anchor=np.array([hips[0],lo[1],hips[2]])
    scale=HEIGHT/(hi[1]-lo[1])
    transform=np.eye(4)
    transform[:3,:3] *= scale
    transform[:3,3] = -anchor*scale
    # glTF ignores skinned mesh node transforms. Keep those nodes at scene root
    # and put the coordinate transform on the armature and rigid scene roots.
    nodes=g.doc['nodes']
    skinned={i for i,n in enumerate(nodes) if 'skin' in n}
    for i in skinned:
        assert not set(nodes[i].get('children',[]))-skinned
    for n in nodes:
        if n.get('children'):
            n['children']=[i for i in n['children'] if i not in skinned]
            if not n['children']:
                del n['children']
    for scene in g.doc['scenes']:
        roots=[i for i in scene['nodes'] if i not in skinned]
        scene['nodes']=[len(nodes),*sorted(skinned)]
        nodes.append(dict(name='AniCharacter normalized rest frame',children=roots,
                          translation=transform[:3,3].tolist(),scale=[scale]*3))
    source=source_path(name)
    part_credit=credit(name, 'Normalized the rest frame, scale, ground plane and assembly labels. ' + ' '.join(NOTES[name]))
    record=dict(version=1,model=name,private=True,source=str(source),source_url=part_credit['source']['url'],
                source_sha256=part_credit['source']['sourceSha256'],staged_glb_sha256=sha(path),fitUp='Y',fitFront='Z',height_m=HEIGHT,
                source_frame='World of source/staged glTF scene after format conversion',source_bounds_m=[lo.tolist(),hi.tolist()],
                source_dimensions_m=(hi-lo).tolist(),source_to_standard=transform.T.flatten().tolist(),
                matrix_order='glTF column-major',joints=sum(len(s['joints']) for s in g.doc.get('skins',[])),
                humanoid_bones={r:g.doc['nodes'][i]['name'] for r,i in roles.items()},meshes=stats,
                textures=len(g.doc.get('images',[])),notes=NOTES[name])
    low,high,_,_,_=inspect(name,g)
    assert abs(low[1])<1e-6 and abs(high[1]-HEIGHT)<1e-6,(low,high)
    record['normalized_bounds_m']=[low.tolist(),high.tolist()]
    record['model_file']='Character.glb'
    record['partCredits']=[part_credit]
    asset=g.doc['asset']
    asset.setdefault('copyright',part_credit['copyright'])
    extras=asset.setdefault('extras',{})
    extras['partCredits']=[part_credit]
    extras['aniNormalization']={key:value for key,value in record.items() if key not in ('meshes','partCredits')}
    out=OUT/name
    out.mkdir(parents=True,exist_ok=True)
    g.save(out/'Character.glb')
    record['sha256']=sha(out/'Character.glb')
    (out/'model.json').write_text(json.dumps(record,indent=2,ensure_ascii=False),encoding='utf-8')
    print(name,'joints',record['joints'],'roles',len(roles),'meshes',len(stats),'textures',record['textures'],
          'bounds',low,high,'hips/head',hips,worlds[roles['head']][:3,3],flush=True)
    return {'name':name,'glb':f'{name}/Character.glb','manifest':f'{name}/model.json'}

if __name__=='__main__':
    OUT.mkdir(parents=True,exist_ok=True)
    catalog=dict(version=1,private=True,fitUp='Y',fitFront='Z',height_m=HEIGHT,models=[normalize(name) for name in NAMES])
    (OUT/'catalog.json').write_text(json.dumps(catalog,ensure_ascii=False,indent=2),encoding='utf-8')




