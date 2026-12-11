"""Rigid similarities and surface-derived motion for the original Stylized hands."""
import numpy as np

from stylized_hands import FINGERS, SEGMENTS, closest_segment, donor_landmarks, unit
from attach_head import parents_of, world_transforms


def hand_frame(wrist, chains):
    forward=unit(chains["Middle"][0]-wrist)
    across=chains["Index"][0]-chains["Little"][0]
    across=unit(across-forward*(across@forward))
    return np.column_stack((forward,across,np.cross(forward,across)))


def source_hand(pos,faces,side,wrist_target):
    wrist,_,chains,_,height=donor_landmarks(pos,faces)
    native_frame=hand_frame(wrist,chains)
    forward=np.array([side,0.,0.])
    across=np.array([0.,0.,1.])
    target_frame=np.column_stack((forward,across,side*np.cross(forward,across)))
    scale=1.703/height
    def convert(points):
        return (points-wrist)@native_frame@target_frame.T*scale+wrist_target

    mirrored=pos*[side,1,1]
    hands=convert(mirrored)
    eligible=(mirrored[:,0]>.19*height)&(np.linalg.norm(mirrored-wrist,axis=1)<.16*height)
    triangles=faces[eligible[faces].all(axis=1)]
    return hands,triangles,np.stack([convert(chain) for chain in chains.values()])


def digit_weights(pos,chains,skin_ids,wrist_id):
    """Skin the authored meshes, isolating the digits after their common web."""
    # Classify in the palm surface plane; dorsal and palmar loops get the same digit.
    flat_pos=pos[:,[0,2]]
    scores,params,bases=[],[],[]
    for chain in chains:
        distance,parameter,base=closest_segment(flat_pos,chain[:,[0,2]])
        scores.append(distance)
        params.append(parameter)
        bases.append(base)
    distances=np.stack(scores,axis=1)
    params=np.stack(params,axis=1)
    thumb=list(FINGERS).index("Thumb")
    nearest=distances[:,:thumb].argmin(axis=1)
    rows=np.arange(len(pos))
    difference=distances[rows,nearest]-distances[:,thumb]
    share=np.clip(.5+difference/.070,0,1)
    share=share*share*(3-2*share)
    # The authored thumb drops towards the palm. Its shadow under the dorsal
    # knuckle plane is visible in projection, but should carry no thumb weight.
    thumb_distance,_,_=closest_segment(pos,chains[thumb])
    through_palm=np.clip((thumb_distance-.008)/.030,0,1)
    share*=1-through_palm*through_palm*(3-2*through_palm)
    affinity=np.zeros_like(distances)
    affinity[:,thumb]=share
    affinity[rows,nearest]=1-share
    dense=np.zeros((len(pos),16))
    dense[:,0]=1
    for index in range(len(chains)):
        influence=np.clip((bases[index]+.34)/.70,0,1)
        influence=influence*influence*(3-2*influence)*affinity[:,index]
        smooth=np.clip(params[:,index]-.52,0,2)
        seg=np.minimum(np.floor(smooth).astype(int),1)
        t=smooth-seg
        t=t*t*(3-2*t)
        id0=1+3*index+seg
        dense[rows,id0]=influence*(1-t)
        dense[rows,id0+1]=influence*t
        dense[:,0]-=influence
    joint_ids=np.r_[wrist_id,skin_ids.ravel()]
    strongest=np.argsort(-dense,axis=1,kind="stable")[:,:4]
    weights=np.maximum(0,np.take_along_axis(dense,strongest,axis=1))
    weights/=weights.sum(1,keepdims=True)
    return joint_ids[strongest],weights


def relocate_digits(glb, skin_index, sides, append_array):
    """Move 30 digit pivots onto donor centerlines while preserving bind rest."""
    skin=glb.doc["skins"][skin_index]
    nodes=glb.doc["nodes"]
    joints=skin["joints"]
    lookup={nodes[n]["name"].split("/")[-1]:i for i,n in enumerate(joints)}
    old_world=np.asarray(world_transforms(nodes))
    target=old_world.copy()
    parent=parents_of(nodes)
    bind=glb.read(skin["inverseBindMatrices"]).reshape(-1,4,4).transpose(0,2,1)
    bind=bind.astype(float)
    changed=set()
    ids=[]
    for suffix,chains in zip(("L","R"),sides):
        indexes=np.array([[lookup[f"{name} {segment}_{suffix}"] for segment in SEGMENTS] for name in FINGERS])
        ids.append((lookup[f"Hand_{suffix}"],indexes))
        for chain,index in zip(chains,indexes):
            for i,j in enumerate(index):
                node=joints[j]
                old=old_world[node]
                forward=unit(chain[i+1]-chain[i])
                face=old[:3,0]
                face=unit(face-forward*(face@forward))
                size=np.linalg.norm(old[:3,:3],axis=0)
                target[node,:3,:3]=np.column_stack((face,forward,np.cross(face,forward)))*size
                target[node,:3,3]=chain[i]
                bind[j]=np.linalg.solve(target[node],old@bind[j])
                changed.add(node)
    for i in changed | {i for i,j in parent.items() if j in changed}:
        node=nodes[i]
        relative=np.linalg.solve(target[parent[i]],target[i])
        for field in ("translation","rotation","scale"):
            node.pop(field,None)
        node["matrix"]=relative.T.ravel().tolist()
    skin["inverseBindMatrices"]=append_array(glb,bind.transpose(0,2,1).reshape(-1,16).astype("<f4"),5126,"MAT4")
    return ids
