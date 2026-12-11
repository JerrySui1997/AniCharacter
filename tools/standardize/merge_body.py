"""Combine Kestern head/hair with the fitted Lan body without re-exporting the head.

Requires a fitted Lan GLB and attach_head.py supplied by the face-rig pipeline.
"""
import argparse
import copy
import json
from pathlib import Path

from face_glb import Glb

ROOT = Path(__file__).resolve().parents[2]


def add(offset, value):
    return value + offset if value is not None else None


def import_document(base, donor):
    """Append a self-contained glTF document, remapping its indices."""
    a, b = base.doc, copy.deepcopy(donor.doc)
    keys = ('nodes', 'meshes', 'skins', 'accessors', 'bufferViews', 'materials', 'textures', 'images', 'samplers')
    offsets = {key: len(a.get(key, [])) for key in keys}
    base.bin.extend(b'\0' * (-len(base.bin) % 4))
    binary_offset = len(base.bin)
    base.bin.extend(donor.bin)
    for view in b.get('bufferViews', []):
        view['byteOffset'] = view.get('byteOffset', 0) + binary_offset
    for acc in b.get('accessors', []):
        if 'bufferView' in acc: acc['bufferView'] += offsets['bufferViews']
        for kind in ('indices', 'values'):
            item = acc.get('sparse', {}).get(kind)
            if item: item['bufferView'] += offsets['bufferViews']
    for image in b.get('images', []):
        if 'bufferView' in image: image['bufferView'] += offsets['bufferViews']
    for texture in b.get('textures', []):
        if 'source' in texture: texture['source'] += offsets['images']
        if 'sampler' in texture: texture['sampler'] += offsets['samplers']
    def fix_textures(obj):
        if isinstance(obj, dict):
            for key, value in obj.items():
                if key.endswith('Texture') and isinstance(value, dict) and 'index' in value:
                    value['index'] += offsets['textures']
                else: fix_textures(value)
        elif isinstance(obj, list):
            for value in obj: fix_textures(value)
    for material in b.get('materials', []): fix_textures(material)
    for mesh in b.get('meshes', []):
        for primitive in mesh['primitives']:
            primitive['attributes'] = {k:v + offsets['accessors'] for k,v in primitive['attributes'].items()}
            if 'indices' in primitive: primitive['indices'] += offsets['accessors']
            if 'material' in primitive: primitive['material'] += offsets['materials']
            for target in primitive.get('targets', []):
                for key in target: target[key] += offsets['accessors']
    for skin in b.get('skins', []):
        skin['joints'] = [i + offsets['nodes'] for i in skin['joints']]
        if 'skeleton' in skin: skin['skeleton'] += offsets['nodes']
        if 'inverseBindMatrices' in skin: skin['inverseBindMatrices'] += offsets['accessors']
    for node in b.get('nodes', []):
        if 'children' in node: node['children'] = [i + offsets['nodes'] for i in node['children']]
        if 'mesh' in node: node['mesh'] += offsets['meshes']
        if 'skin' in node: node['skin'] += offsets['skins']
    for key in keys: a.setdefault(key, []).extend(b.get(key, []))
    scene = a['scenes'][a.get('scene', 0)]
    for index in b['scenes'][b.get('scene', 0)]['nodes']:
        scene['nodes'].append(index + offsets['nodes'])
    return offsets


def clean_carrier(glb):
    doc = glb.doc
    keep = {'Head', 'Hair', 'Hair.001', 'Hair.002'}
    for node in doc['nodes']:
        if 'mesh' in node and node.get('name') not in keep:
            node.pop('mesh')
            node.pop('skin', None)
            node.pop('weights', None)
    doc.pop('animations', None)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--carrier', type=Path, default=ROOT / 'output/Kestern/Kestern.glb')
    parser.add_argument('--body', type=Path, required=True)
    parser.add_argument('--seam', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    original = Glb(args.carrier)
    donor = Glb(args.body)
    clean_carrier(original)
    offsets = import_document(original, donor)
    extras = original.doc.setdefault('asset', {}).setdefault('extras', {})
    body_extras = donor.doc.get('asset', {}).get('extras', {})
    extras['aniBody'] = copy.deepcopy(body_extras.get('aniBody', {}))
    credits = copy.deepcopy(body_extras.get('partCredits', []))
    for credit in credits:
        if credit.get('source', {}).get('name') == 'Lan':
            credit['copyright'] = 'Lan by -Short-'
            credit['source']['author'] = '-Short-'
    extras.setdefault('partCredits', []).extend(credits)
    print('Lan node offset:', offsets['nodes'])
    print('Lan nodes:', [(i + offsets['nodes'], node.get('name')) for i, node in enumerate(donor.doc['nodes']) if node.get('name')])
    name_to_index = {node.get('name'): i for i, node in enumerate(original.doc['nodes']) if node.get('name')}
    changes = attach_head(original.doc, kestern_head=name_to_index['DEF-spine.006'],
                          kestern_neck=name_to_index['DEF-spine.004'], kestern_chest=name_to_index['DEF-spine.003'],
                          lan_head=name_to_index['Lan/Head'], lan_neck=name_to_index['Lan/Neck'], lan_chest=name_to_index['Lan/Chest'])
    print('Reparented', len(changes), 'Kestern head/hair joints')
    unify_seam(original, args.seam)
    compact(original)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    original.save(args.output)



import numpy as np
from attach_head import attach_head


def append_array(glb, data, component_type, kind):
    data = np.ascontiguousarray(data)
    glb.bin.extend(b'\0' * (-len(glb.bin) % 4))
    view = {'buffer': 0, 'byteOffset': len(glb.bin), 'byteLength': data.nbytes}
    glb.bin.extend(data.tobytes())
    glb.doc['bufferViews'].append(view)
    accessor = {'bufferView': len(glb.doc['bufferViews']) - 1, 'componentType': component_type,
                'count': len(data), 'type': kind}
    glb.doc['accessors'].append(accessor)
    return len(glb.doc['accessors']) - 1


def matrix_data(glb, index):
    acc = glb.doc['accessors'][index]
    return np.frombuffer(glb.view(acc['bufferView']), dtype='<f4', count=acc['count']*16,
                         offset=acc.get('byteOffset', 0)).reshape(-1, 16).copy()


def unify_seam(glb, seam_path):
    doc=glb.doc
    head_node=next(n for n in doc['nodes'] if n.get('name')=='Head')
    body_node=next(n for n in doc['nodes'] if n.get('name')=='StudioBody')
    head_mesh=doc['meshes'][head_node['mesh']]; body_mesh=doc['meshes'][body_node['mesh']]
    assert len(body_mesh['primitives'])==1
    head_prim=head_mesh['primitives'][0]; body_prim=body_mesh['primitives'][0]
    head_skin=doc['skins'][head_node['skin']];body_skin=doc['skins'][body_node['skin']]
    head_joints=glb.read(head_prim['attributes']['JOINTS_0']);head_weights=glb.read(head_prim['attributes']['WEIGHTS_0'])
    joints=glb.read(body_prim['attributes']['JOINTS_0']).astype('<u2');weights=glb.read(body_prim['attributes']['WEIGHTS_0']).astype('<f4')
    head_mats=matrix_data(glb,head_skin['inverseBindMatrices']);body_mats=matrix_data(glb,body_skin['inverseBindMatrices'])
    mapping={node:i for i,node in enumerate(body_skin['joints'])}
    seam=json.loads(seam_path.read_text(encoding='utf-8'))['seamVertices']
    for pair in seam:
        head_index=pair['head'];body_index=pair['body']
        for k in range(4):
            weight=float(head_weights[head_index,k])
            if weight<=0:
                joints[body_index,k]=0;weights[body_index,k]=0;continue
            old_index=int(head_joints[head_index,k]);node=head_skin['joints'][old_index]
            if node not in mapping:
                mapping[node]=len(body_skin['joints']);body_skin['joints'].append(node)
                body_mats=np.vstack((body_mats,head_mats[old_index]))
            joints[body_index,k]=mapping[node];weights[body_index,k]=weight
    body_prim['attributes']['JOINTS_0']=append_array(glb,joints,5123,'VEC4')
    body_prim['attributes']['WEIGHTS_0']=append_array(glb,weights,5126,'VEC4')
    body_skin['inverseBindMatrices']=append_array(glb,body_mats.astype('<f4'),5126,'MAT4')
    body_skin.pop('skeleton',None)
    print('Matched seam vertices:',len(seam),'body skin joints:',len(body_skin['joints']))






def compact(glb):
    """Remove inactive meshes, materials, texture assets and binary views."""
    d=glb.doc
    def prune(key, used):
        used=sorted(used); old=d.get(key,[]); mapping={n:i for i,n in enumerate(used)}
        d[key]=[old[n] for n in used]
        return mapping
    mesh_map=prune('meshes',{n['mesh'] for n in d['nodes'] if 'mesh' in n})
    for n in d['nodes']:
        if 'mesh' in n:n['mesh']=mesh_map[n['mesh']]
    primitives=[p for mesh in d['meshes'] for p in mesh['primitives']]
    material_map=prune('materials',{p['material'] for p in primitives if 'material' in p})
    for p in primitives:
        if 'material' in p:p['material']=material_map[p['material']]
    def texture_refs(obj):
        if isinstance(obj,dict):
            for k,v in obj.items():
                if k.endswith('Texture') and isinstance(v,dict) and 'index' in v: yield v
                else:yield from texture_refs(v)
        elif isinstance(obj,list):
            for v in obj:yield from texture_refs(v)
    refs=list(texture_refs(d['materials']))
    texture_map=prune('textures',{r['index'] for r in refs})
    for ref in refs:ref['index']=texture_map[ref['index']]
    image_map=prune('images',{t['source'] for t in d['textures'] if 'source' in t})
    sampler_map=prune('samplers',{t['sampler'] for t in d['textures'] if 'sampler' in t})
    for t in d['textures']:
        if 'source' in t:t['source']=image_map[t['source']]
        if 'sampler' in t:t['sampler']=sampler_map[t['sampler']]
    used=set()
    for p in primitives:
        used.update(p['attributes'].values())
        if 'indices' in p:used.add(p['indices'])
        for t in p.get('targets',[]):used.update(t.values())
    for skin in d['skins']:
        if 'inverseBindMatrices' in skin:used.add(skin['inverseBindMatrices'])
    access_map=prune('accessors',used)
    for p in primitives:
        p['attributes']={k:access_map[v] for k,v in p['attributes'].items()}
        if 'indices' in p:p['indices']=access_map[p['indices']]
        for t in p.get('targets',[]):
            for k in t:t[k]=access_map[t[k]]
    for skin in d['skins']:
        if 'inverseBindMatrices' in skin:skin['inverseBindMatrices']=access_map[skin['inverseBindMatrices']]
    used=set()
    for a in d['accessors']:
        if 'bufferView' in a:used.add(a['bufferView'])
        for name in ('indices','values'):
            if name in a.get('sparse',{}):used.add(a['sparse'][name]['bufferView'])
    for image in d['images']:
        if 'bufferView' in image:used.add(image['bufferView'])
    old_views=d['bufferViews'];old_binary=glb.bin; binary=bytearray();mapping={}
    for index in sorted(used):
        view=copy.deepcopy(old_views[index]);start=view.get('byteOffset',0);binary.extend(b'\0'*(-len(binary)%4));view['byteOffset']=len(binary);binary.extend(old_binary[start:start+view['byteLength']]);mapping[index]=len(mapping)
        if 'new_views' not in locals():new_views=[]
        new_views.append(view)
    d['bufferViews']=new_views;glb.bin=binary
    for a in d['accessors']:
        if 'bufferView' in a:a['bufferView']=mapping[a['bufferView']]
        for name in ('indices','values'):
            if name in a.get('sparse',{}):a['sparse'][name]['bufferView']=mapping[a['sparse'][name]['bufferView']]
    for image in d['images']:
        if 'bufferView' in image:image['bufferView']=mapping[image['bufferView']]

if __name__ == '__main__': main()


