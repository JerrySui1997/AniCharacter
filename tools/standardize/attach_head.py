"""Attach Kestern face and hair joints to the replacement body without rebinding."""
import numpy as np
from face_glb import local_transform

HEAD_ROOT_PREFIXES=('DEF-face-shape.','DEF-hair','DEF-cheek.','DEF-mouth-','DEF-nose','DEF-eye.')

def parents_of(nodes):
    return {child:i for i,node in enumerate(nodes) for child in node.get('children',[])}

def world_transforms(nodes):
    parents=parents_of(nodes)
    cache={}
    def at(i):
        if i not in cache:
            local=local_transform(nodes[i])
            cache[i]=at(parents[i])@local if i in parents else local
        return cache[i]
    return [at(i) for i in range(len(nodes))]

def attach_head(document, kestern_head, kestern_neck, kestern_chest, lan_head, lan_neck, lan_chest):
    """Attach source cranial joints to target head/neck/chest by explicit node index.

    Scene placement and all neutral joint matrices remain identical. Original inverse bind
    matrices and vertices can therefore be retained. Returns the moved node indices.
    """
    nodes=document['nodes']
    parents=parents_of(nodes)
    rest=world_transforms(nodes)
    first_neck=parents[kestern_head]
    assert parents[first_neck]==kestern_neck
    assert parents[kestern_neck]==kestern_chest
    spine=kestern_chest
    while nodes[parents[spine]].get('name','').startswith('DEF-spine'):
        spine=parents[spine]
    kestern_rig=parents[spine]
    detached=[i for i in nodes[kestern_rig]['children']
              if nodes[i].get('name','').startswith(HEAD_ROOT_PREFIXES)]
    assert {'DEF-eye.L','DEF-eye.R','DEF-mouth-position','DEF-nose'}<={nodes[i]['name'] for i in detached}
    links={kestern_head:lan_head,first_neck:lan_neck,kestern_neck:lan_neck,kestern_chest:lan_chest}
    links.update((i,kestern_head) for i in detached)
    for i,parent in links.items():
        n=nodes[i]
        former_parent=nodes[parents[i]]
        former_parent['children'].remove(i)
        if not former_parent['children']:
            del former_parent['children']
        nodes[parent].setdefault('children',[]).append(i)
        relative=np.linalg.solve(rest[parent],rest[i])
        for field in ('translation','rotation','scale'):
            n.pop(field,None)
        n['matrix']=relative.T.reshape(-1).tolist()
        if 'extras' in n:
            n['extras'].pop('humanoidBone',None)

    # The original lower body joints and moved joints must share a scene ancestor.
    def root(i):
        parent=parents_of(nodes)
        while i in parent:
            i=parent[i]
        return i
    rig_roots={root(i) for i in (kestern_rig,lan_head)}
    if len(rig_roots)>1:
        root_index=len(nodes)
        nodes.append({'name':'Shared facial and body rig root','children':sorted(rig_roots)})
        for scene in document['scenes']:
            if rig_roots.intersection(scene['nodes']):
                scene['nodes']=[i for i in scene['nodes'] if i not in rig_roots]+[root_index]
    for skin in document.get('skins',[]):
        if kestern_head in skin['joints']:
            # The optional skin root can no longer be just one of the two branches.
            if len(rig_roots)>1:
                skin['skeleton']=root_index
            else:
                skin['skeleton']=root(kestern_head)
    actual=world_transforms(nodes)
    assert np.allclose(rest,actual[:len(rest)],rtol=1e-9,atol=1e-9)
    return links
