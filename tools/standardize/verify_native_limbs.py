"""Compare fitted limb motion with all authored skin influences in the original Lan GLB."""
import json
from pathlib import Path
import numpy as np
from face_glb import Glb
from verify_head_pose import named, pose_world, skin_primitive


def mesh_part(model, name):
    node = model.doc['nodes'][named(model.doc, name, True)]
    return node, model.doc['meshes'][node['mesh']]['primitives'][0]


def main():
    local = Path('assets/local/standardized')
    fitted = Glb(local/'Studio character.glb')
    if fitted.doc['asset'].get('extras',{}).get('aniBody',{}).get('source')=='Stylized Woman':
        from verify_stylized_pose import verify
        print(json.dumps(verify(local/'Studio character.glb','StudioBody'),indent=2))
        return
    raw = Glb(local/'models/Lan/Character.glb')
    baseline = Glb(Path('.cache/standardize/body-compare/Lan-fitted.glb'))
    bodies = (mesh_part(raw, 'body'), mesh_part(fitted, 'StudioBody'))
    models = (raw, fitted)
    _, reference = mesh_part(baseline, 'StudioBody')
    installed = bodies[1][1]
    assert np.array_equal(baseline.read(reference['indices']), fitted.read(installed['indices']))
    assert np.array_equal(baseline.read(reference['attributes']['TEXCOORD_0']),
                          fitted.read(installed['attributes']['TEXCOORD_0']))
    # Use indexed neutral positions before the rest sculpt, but evaluate both rest
    # and motion through the installed rig, inverse binds, and skin weights.
    neutral_positions = (None, baseline.read(reference['attributes']['POSITION']))
    rest = [pose_world(m.doc, []) for m in models]
    joints = [named(m.doc, n) for m,n in zip(models, ['Hips','Lan/Hips'])]
    register = rest[1][joints[1]] @ np.linalg.inv(rest[0][joints[0]])
    neutral = [skin_primitive(m,n,p,w,positions=x)
               for m,(n,p),w,x in zip(models,bodies,rest,neutral_positions)]
    source_neutral = neutral[0] @ register[:3,:3].T + register[:3,3]
    # Surface UV seams have coincident render vertices. Compare exact matched positions
    # outside the deliberately remodeled collar to the nearest 0.1 mm.
    samples = {tuple(k):i for i,k in enumerate(np.rint(source_neutral*10000).astype(int))}
    body_rows, source_rows = [], []
    for i,(position,k) in enumerate(zip(neutral[1],np.rint(neutral[1]*10000).astype(int))):
        key = tuple(k)
        if key in samples and (position[1]<1.32 or abs(position[0])>.10):
            source_rows.append(samples[key])
            body_rows.append(i)
    assert len(body_rows)>38000
    poses = [('shoulder', 'Upperarm_L', 2, 40), ('elbow', 'Lowerarm_L', 1, 60),
             ('index', 'Index proximal_L', 2, 55), ('knee', 'Lowerleg_L', 0, 55), ('ankle', 'Foot_L', 0, 25)]
    report = {'matchedVertices':len(body_rows),'poses':{}}
    for label,name,axis,angle in poses:
        deltas=[]
        for i,m in enumerate(models):
            bone = named(m.doc, name if i==0 else 'Lan/'+name)
            transformed = pose_world(m.doc, [(bone,axis,angle)])
            n,p=bodies[i]
            deltas.append(skin_primitive(m,n,p,transformed,positions=neutral_positions[i])-neutral[i])
        original = deltas[0][source_rows] @ register[:3,:3].T
        result = deltas[1][body_rows]
        movement = np.linalg.norm(original,axis=1)
        moving = movement>.0001
        error = np.linalg.norm(original-result,axis=1)*1000
        assert moving.sum()>10 and np.percentile(error[moving],99)<1.5
        report['poses'][label]={'degrees':angle,'moving':int(moving.sum()),
             '99thPercentileErrorMm':float(np.percentile(error[moving],99)), 'maxErrorMm':float(error.max())}
    print(json.dumps(report,indent=2))


if __name__=='__main__':
    main()

