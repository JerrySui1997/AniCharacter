"""Fit a complete authored anime body and its native skeleton to the studio head."""
from pathlib import Path
import argparse
import json
import numpy as np

from face_glb import BASE, Glb, local_transform
from provenance import credit

LIB = Path('assets/local/standardized/models')
OUT = Path('.cache/standardize/body-compare')
NODES = {'Lan': 'body', 'Audrey': 'Body_Base'}


def accessor(g, index, *, normalized=False):
    a = g.doc['accessors'][index]
    view = g.doc['bufferViews'][a['bufferView']]
    dt = np.dtype({5126:'<f4',5123:'<u2',5125:'<u4',5121:'u1'}[a['componentType']])
    size = {'VEC2':2,'VEC3':3,'VEC4':4,'SCALAR':1,'MAT4':16}[a['type']]
    v = np.ndarray((a['count'],size), dt, buffer=g.view(a['bufferView']), offset=a.get('byteOffset',0),
                   strides=(view.get('byteStride',dt.itemsize*size),dt.itemsize)).copy()
    return v.astype(float)/np.iinfo(dt).max if normalized and a.get('normalized') else v


def world_matrices(nodes):
    parents = {c:i for i,n in enumerate(nodes) for c in n.get('children',[])}
    matrices = {}
    def world(i):
        if i not in matrices:
            local = local_transform(nodes[i])
            matrices[i] = world(parents[i]) @ local if i in parents else local
        return matrices[i]
    return parents, np.array([world(i) for i in range(len(nodes))])


def loops(pos, tris):
    _, representatives, inv = np.unique(np.round(pos*1.e5).astype('i8'),axis=0,return_index=True,return_inverse=True)
    edges = inv.reshape(-1)[tris[:,[0,1,1,2,2,0]].reshape(-1,2)]
    edges, counts = np.unique(np.sort(edges,axis=1),axis=0,return_counts=True)
    graph = {}
    for a,b in representatives[edges[counts==1]]:
        graph.setdefault(int(a),set()).add(int(b))
        graph.setdefault(int(b),set()).add(int(a))
    left=set(graph)
    while left:
        a=min(left)
        ring=[]
        while a in left and len(graph[a])==2:
            left.remove(a)
            ring.append(a)
            a=next((b for b in sorted(graph[a]) if b in left),ring[0])
        if ring and ring[0] in graph[ring[-1]]:
            yield np.array(ring)
        else:
            left.discard(a)


def center_xz(p):
    bounds = p[:,[0,2]]
    return (bounds.min(0)+bounds.max(0))/2


def angles(p, center):
    return np.arctan2(p[...,2]-center[1],p[...,0]-center[0]) % (2*np.pi)


def on_rays(p, center, theta):
    a = np.broadcast_to(p[:,[0,2]]-center,(len(theta),len(p),2))
    edge = np.roll(p,-1,axis=0) - p
    ray = np.stack((np.cos(theta),np.sin(theta)),axis=1)[:,None,:]
    d = ray[...,0]*edge[:,2]-ray[...,1]*edge[:,0]
    t = np.divide(a[...,0]*ray[...,1]-a[...,1]*ray[...,0],d,out=np.full_like(d,-10.),where=np.abs(d)>1.e-12)
    hits = p[None,:,:] + t[:,:,None]*edge
    valid = (t>=-2.e-6)&(t<=1+2.e-6)&(((hits[:,:,[0,2]]-center)*ray).sum(axis=2)>0)
    if not np.all(valid.any(1)):
        raise ValueError('The neck rim cannot be registered radially.')
    return hits[np.arange(len(theta)),valid.argmax(1)]


def srgb_to_linear(c):
    c=np.clip(c/255.,0,1)
    return np.where(c<=.04045,c/12.92,((c+.055)/1.055)**2.4)


def image_pixels(g, prim, uv):
    texture,factor,_=g.texture(prim)
    if texture is None:
        return np.tile(255 * factor[:3]**(1/2.2),(len(uv),1))
    x = np.minimum(((uv[:,0]%1)*texture.shape[1]).astype(int),texture.shape[1]-1)
    y = np.minimum(((uv[:,1]%1)*texture.shape[0]).astype(int),texture.shape[0]-1)
    return texture[y,x,:3].astype(float)


def trim_neck(pos, normals, uv, paint, joints, weights, triangles, distance):
    """Clip only the donor neck, interpolating the authored UVs and skin at the cut."""
    below=distance<=0
    retained=triangles[below[triangles].all(axis=1)]
    crossing=triangles[below[triangles].any(axis=1)&~below[triangles].all(axis=1)]
    arrays=[pos,normals,uv,paint,joints,weights]
    extra=[[] for _ in arrays]
    pairs={}
    def intersect(a,b):
        key=tuple(sorted((int(a),int(b))))
        if key not in pairs:
            t=distance[a]/(distance[a]-distance[b])
            for src,dst in zip(arrays[:4],extra[:4]):
                dst.append((1-t)*src[a]+t*src[b])
            combined=np.bincount(np.r_[joints[a],joints[b]],weights=np.r_[(1-t)*weights[a],t*weights[b]],
                                 minlength=int(joints.max())+1)
            chosen=np.argsort(-combined,kind='stable')[:weights.shape[1]]
            extra[4].append(chosen)
            extra[5].append(combined[chosen]/combined[chosen].sum())
            pairs[key]=len(pos)+len(extra[0])-1
        return pairs[key]
    cut_faces=[]
    for tri in crossing:
        poly=[]
        for a,b in zip(tri,np.roll(tri,-1)):
            if below[a]: poly.append(a)
            if below[a]!=below[b]: poly.append(intersect(a,b))
        cut_faces.extend([poly[0],poly[i],poly[i+1]] for i in range(1,len(poly)-1))
    triangles=np.vstack((retained,cut_faces))
    keep,inverse=np.unique(triangles.ravel(),return_inverse=True)
    values=[np.vstack((src,dst))[keep] for src,dst in zip(arrays,extra)]
    return (*values,inverse.reshape(-1,3))


def zip_triangles(lower, top, pos, center):
    rings=[sorted(r,key=lambda v: angles(pos[v],center)) for r in (lower,top)]
    l,h=rings
    i=j=0
    while i<len(l) or j<len(h):
        l1=l[(i+1)%len(l)]
        h1=h[(j+1)%len(h)]
        a=angles(pos[l1],center)+(2*np.pi if i+1==len(l) else 0) if i<len(l) else np.inf
        b=angles(pos[h1],center)+(2*np.pi if j+1==len(h) else 0) if j<len(h) else np.inf
        if a<=b:
            tri=[l[i%len(l)],h[j%len(h)],l1]
            i+=1
        else:
            tri=[l[i%len(l)],h[j%len(h)],h1]
            j+=1
        yield tri


def build(name):
    src = Glb(LIB/name/'Character.glb')
    k = Glb(BASE)
    head = k.doc['meshes'][next(n['mesh'] for n in k.doc['nodes'] if n['name']=='Head')]['primitives'][0]
    head_pos = accessor(k,head['attributes']['POSITION'])
    head_uv = accessor(k,head['attributes']['TEXCOORD_0'])
    head_tris = accessor(k,head['indices']).reshape(-1,3)
    head_ring = min(loops(head_pos,head_tris),key=lambda ring:head_pos[ring,1].mean())
    goal = head_pos[head_ring].astype(float)
    head_colors = image_pixels(k,head,head_uv[head_ring])
    assert len(goal)==14
    nodes=src.doc['nodes']
    parents,world=world_matrices(nodes)
    obj=next(n for n in nodes if n['name']==NODES[name] and 'mesh' in n)
    skin=src.doc['skins'][obj['skin']]
    prim=src.doc['meshes'][obj['mesh']]['primitives'][0]
    attrs=prim['attributes']
    ibm=accessor(src,skin['inverseBindMatrices']).reshape(-1,4,4).transpose(0,2,1)
    sk=np.concatenate([accessor(src,attrs[k]) for k in ('JOINTS_0','JOINTS_1') if k in attrs],axis=1)
    wt=np.concatenate([accessor(src,attrs[k],normalized=True) for k in ('WEIGHTS_0','WEIGHTS_1') if k in attrs],axis=1)
    wt=wt/wt.sum(axis=1,keepdims=True)
    rest=(world[skin['joints']]@ibm)[sk]
    matrix=np.einsum('vi,vijk->vjk',wt,rest)
    source_pos=accessor(src,attrs['POSITION'])
    source_count=len(np.unique(np.round(source_pos*1.e5),axis=0))
    pos=(matrix[:,:3,:3]@source_pos[:,:,None]).squeeze(-1)+matrix[:,:3,3]
    normals=np.linalg.solve(matrix[:,:3,:3].transpose(0,2,1),accessor(src,attrs['NORMAL'])[:,:,None]).squeeze(-1)
    normals/=np.maximum(np.linalg.norm(normals,axis=1,keepdims=True),1.e-10)
    tris=accessor(src,prim['indices']).reshape(-1,3)
    # Use original coordinates to weld UV splits before the author's small skinning roundoff.
    openings=list(loops(source_pos,tris))
    if len(openings)!=1:
        raise ValueError(f'{name} body has {len(openings)} open boundaries; expected just the neck.')
    goal_center=center_xz(goal)
    floor=pos[:,1].min()
    drop=.012
    # The head already contains its own neck. Register soles, shoulders and skull pivot,
    # then cut away the overlapping part of the donor neck.
    k_nodes=k.doc['nodes']
    _,k_world=world_matrices(k_nodes)
    expected=[k_world[next(i for i,n in enumerate(k_nodes) if n['name']==label),:3,3]
              for label in ('DEF-spine.006','DEF-upper_arm.L','DEF-upper_arm.R')]
    actual=[world[next(i for i,n in enumerate(nodes) if n.get('extras',{}).get('humanoidBone')==role),:3,3]
            for role in ('head','leftUpperArm','rightUpperArm')]
    actual_y=np.array(actual)[:,1]-floor
    scale=actual_y@np.array(expected)[:,1]/(actual_y@actual_y)
    offset=expected[0]-scale*actual[0]
    offset[1]=-scale*floor
    registration=np.eye(4)*scale
    registration[3,3]=1
    registration[:3,3]=offset
    pos=pos*scale+offset
    uv=accessor(src,attrs['TEXCOORD_0']).copy()
    authored_colors=image_pixels(src,prim,uv)
    plane=np.linalg.lstsq(np.c_[goal[:,[0,2]],np.ones(len(goal))],goal[:,1],rcond=None)[0]
    radial_pos=np.linalg.norm(pos[:,[0,2]]-goal_center,axis=1)
    away=np.clip((radial_pos-.055)/.075,0,1)
    cut_height=np.c_[pos[:,[0,2]],np.ones(len(pos))]@plane-drop+.25*away*away*(3-2*away)
    pos,normals,uv,authored_colors,sk,wt,tris=trim_neck(pos,normals,uv,authored_colors,sk,wt,tris,pos[:,1]-cut_height)
    openings=list(loops(pos,tris))
    if len(openings)!=1:
        raise ValueError(f'{name} trimmed body has {len(openings)} open boundaries.')
    rim=openings[0]
    old_ring=pos[rim].copy()
    cut_center=center_xz(old_ring)
    theta=np.linspace(0,2*np.pi,360,endpoint=False)
    radial=np.linalg.norm((on_rays(old_ring,cut_center,theta)[:,[0,2]]-cut_center)-
                          (on_rays(goal,goal_center,theta)[:,[0,2]]-goal_center),axis=1)
    # Match the new section gradually over the last 7 cm. Keep the authored shoulder silhouette.
    upper=np.where((pos[:,1]>old_ring[:,1].min()-.07) & (np.abs(pos[:,0]-goal_center[0])<.10))[0]
    theta=angles(pos[upper],cut_center)
    sample=on_rays(old_ring,cut_center,theta)
    aim=on_rays(goal,goal_center,theta)
    f=np.clip(1+(pos[upper,1]-sample[:,1])/.07,0,1)
    ease=f*f*(3-2*f)
    displacement=aim-sample
    displacement[:,1]-=drop
    pos[upper]+=.55*ease[:,None]*displacement
    # Match the neutral skin swatch, retaining source paint variation and gentle form shading.
    base_color=np.median(head_colors,axis=0)
    luminance=authored_colors@np.array([.2126,.7152,.0722])
    reference=np.percentile(luminance,85)
    color=srgb_to_linear(base_color[None,:]+(luminance-reference)[:,None]*.85)
    light=np.clip(normals@np.array([-.25,.65,.72]),0,1)
    color*=(.75+.25*light[:,None])
    # At the collar retain the imported head's painted warmth under the same unlit shader.
    color[upper]=(1-ease*.92)[:,None]*color[upper]+(ease*.92)[:,None]*srgb_to_linear(base_color)
    order=np.argsort(-wt,axis=1,kind='stable')[:,:4]
    js=np.take_along_axis(sk,order,axis=1)
    ws=np.take_along_axis(wt,order,axis=1)
    omitted=1-ws.sum(axis=1)
    ws=ws/ws.sum(axis=1,keepdims=True)
    # Use a separate UV strip for the new collar; the source paint islands keep their relative positions.
    uv[:,1]*=.94
    lower=np.arange(len(pos),len(pos)+len(rim))
    top=np.arange(lower[-1]+1,lower[-1]+1+len(goal))
    pos=np.vstack((pos,pos[rim],goal))
    color=np.vstack((color,color[rim],srgb_to_linear(head_colors)))
    uv=np.vstack((uv,np.c_[angles(pos[rim],goal_center)/(2*np.pi),np.full(len(rim),.95)],
                     np.c_[angles(goal,goal_center)/(2*np.pi),np.full(len(goal),.994)]))
    joint_names=[nodes[j]['name'] for j in skin['joints']]
    neck_index=next(i for i,n in enumerate(joint_names) if n.lower()=='neck')
    js=np.vstack((js,js[rim],np.tile([neck_index,0,0,0],(len(top),1))))
    ws=np.vstack((ws,ws[rim],np.tile([1.,0,0,0],(len(top),1))))
    extra=list(zip_triangles(lower,top,pos,goal_center))
    # Duplicate render vertices where the collar wraps past U=1.
    clones={}
    for tri in extra:
        if np.ptp(uv[tri,0])>.5:
            for i,v in enumerate(tri):
                if uv[v,0]<.5:
                    if v not in clones:
                        clones[v]=len(pos)
                        pos=np.vstack((pos,pos[v]))
                        color=np.vstack((color,color[v]))
                        js=np.vstack((js,js[v]))
                        ws=np.vstack((ws,ws[v]))
                        uv=np.vstack((uv,uv[v]+[1.,0.]))
                    tri[i]=clones[v]
    all_tris=np.vstack((tris,extra)).astype(np.uint32)
    fn=np.cross(pos[all_tris[:,1]]-pos[all_tris[:,0]],pos[all_tris[:,2]]-pos[all_tris[:,0]])
    assert np.min(np.linalg.norm(fn[len(tris):],axis=1))>1.e-9
    _,inv=np.unique(np.round(pos*1.e5).astype('i8'),axis=0,return_inverse=True)
    inv=inv.reshape(-1)
    acc=np.zeros((inv.max()+1,3))
    for col in range(3):
        np.add.at(acc,inv[all_tris[:,col]],fn)
    new_normals=acc[inv]
    new_normals/=np.maximum(np.linalg.norm(new_normals,axis=1,keepdims=True),1.e-9)
    new_normals[:len(normals)]=np.where((pos[:len(normals),1]<old_ring[:,1].min()-.07)[:,None],normals,new_normals[:len(normals)])
    seam=[{'body':int(i),'head':int(h)} for i,h in zip(top,head_ring)]
    seam.extend({'body':clones[x['body']],'head':x['head']} for x in seam[:] if x['body'] in clones)
    head_normals=accessor(k,head['attributes']['NORMAL'])
    for pair in seam:
        new_normals[pair['body']]=head_normals[pair['head']]
    collar_u=uv[lower[0]:,0]
    collar_u[:]=.005+.99*(collar_u-collar_u.min())/np.ptp(collar_u)
    metrics={'source':name,'bodyNode':'StudioBody','sourceNeckVertices':len(rim),'headNeckVertices':len(top),
             'heightScale':float(scale),'sourceNeckPerimeterMmAtScale':float(1000*np.linalg.norm(old_ring-np.roll(old_ring,1,axis=0),axis=1).sum()),
             'centeredRadialGapBeforeFitRmsMm':float(1000*np.sqrt(np.mean(radial**2))),
             'centeredRadialGapBeforeFitMaxMm':float(1000*radial.max()),'joinedSeamGapMaxMm':0,
             'weldedSourceVertices':source_count,
             'shoulderHeightErrorMm':float(1000*abs(actual[1][1]*scale+offset[1]-expected[1][1])),
             'skullPivotHeightErrorMm':float(1000*abs(actual[0][1]*scale+offset[1]-expected[0][1])),
             'weightReducedVertices':int((omitted>1.e-5).sum()),'maxDiscardedWeight':float(omitted.max()),
             'seamVertices':seam}
    output=Glb.__new__(Glb)
    asset=output.doc={'asset':{'version':'2.0','generator':'AniCharacter native body fitter','extras':{}},
        'scene':0,'scenes':[{'nodes':[]}],'nodes':[],'buffers':[{}],'bufferViews':[],'accessors':[],
        'extensionsUsed':['KHR_materials_unlit']}
    output.bin=bytearray()
    def write(v,format,typ,component,target=None,bounds=False):
        values=np.ascontiguousarray(v,dtype=format)
        output.bin.extend(b'\0'*((-len(output.bin))%4))
        view={'buffer':0,'byteOffset':len(output.bin),'byteLength':values.nbytes}
        if target: view['target']=target
        a={'bufferView':len(asset['bufferViews']),'componentType':component,'count':len(values),'type':typ}
        if bounds:
            a.update(min=values.min(axis=0).tolist(),max=values.max(axis=0).tolist())
        asset['bufferViews'].append(view)
        asset['accessors'].append(a)
        output.bin.extend(values.tobytes())
        return len(asset['accessors'])-1
    skin_joints=np.array(skin['joints'])
    keep=set(int(v) for v in skin_joints[np.unique(js[ws>0])])
    keep.update(i for i in skin_joints if nodes[i].get('extras',{}).get('humanoidBone') in ('hips','chest','neck','head'))
    kept=sorted(keep)
    index_of={v:i for i,v in enumerate(kept)}
    def ancestor(i):
        while i in parents:
            i=parents[i]
            if i in index_of: return i
        return None
    globals_=registration@world
    children={}
    roots=[]
    for i in kept:
        par=ancestor(i)
        mat=globals_[i] if par is None else np.linalg.solve(globals_[par],globals_[i])
        desc={'name':name+'/'+nodes[i]['name'],'matrix':mat.T.flatten().tolist(),
              'extras':{**nodes[i].get('extras',{}),'originalName':nodes[i]['name']}}
        asset['nodes'].append(desc)
        if par is None: roots.append(index_of[i])
        else: children.setdefault(index_of[par],[]).append(index_of[i])
    for par,kids in children.items():
        asset['nodes'][par]['children']=kids
    assert len(roots)==1
    metrics['weightedNativeJoints']=len(np.unique(js[ws>0]))
    mapping=np.array([index_of.get(j,0) for j in skin_joints])
    mapped_influences=np.where(ws>0,mapping[js],0)
    asset['skins']=[{'name':name+' body rig','skeleton':roots[0],'joints':list(range(len(kept))),
        'inverseBindMatrices':write(np.linalg.inv(globals_[kept]).transpose(0,2,1).reshape(-1,16),'<f4','MAT4',5126)}]
    attr={'POSITION':write(pos,'<f4','VEC3',5126,34962,True),'NORMAL':write(new_normals,'<f4','VEC3',5126,34962),
          'COLOR_0':write(color.clip(0,1),'<f4','VEC3',5126,34962),'TEXCOORD_0':write(uv,'<f4','VEC2',5126,34962),
          'JOINTS_0':write(mapped_influences,'<u2','VEC4',5123,34962),'WEIGHTS_0':write(ws,'<f4','VEC4',5126,34962)}
    asset['meshes']=[{'name':'StudioBody','primitives':[{'attributes':attr,'indices':write(all_tris.ravel(),'<u4','SCALAR',5125,34963),'material':0}]}]
    asset['materials']=[{'name':'Bare skin','pbrMetallicRoughness':{'baseColorFactor':[1,.94,.91,1],'metallicFactor':0,'roughnessFactor':1},
                         'extensions':{'KHR_materials_unlit':{}}}]
    asset['scenes'][0]['nodes']=roots+[len(asset['nodes'])]
    asset['nodes'].append({'mesh':0,'skin':0,'name':'StudioBody','extras':{'partSlot':'body'}})
    asset['asset']['extras']['partCredits']=[credit(name,'Fitted the authored bare body and native body rig to the shared head, rebuilt the neck join and matched skin paint.')]
    asset['asset']['extras']['aniBody']={'source':name,'meshNode':'StudioBody','garments':0,'fit':'Fitted native skinned body'}
    OUT.mkdir(parents=True,exist_ok=True)
    output.save(OUT/(name+'-fitted.glb'))
    (OUT/(name+'-fit.json')).write_text(json.dumps(metrics,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({k:v for k,v in metrics.items() if k!='seamVertices'}))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('candidate',choices=NODES,default='Lan',nargs='?')
    build(parser.parse_args().candidate)
