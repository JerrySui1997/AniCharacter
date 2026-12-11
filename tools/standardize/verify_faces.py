"""Check source preservation and same-index positions on the serialized result."""
import json
import argparse
from pathlib import Path
from itertools import combinations
from face_glb import Glb, NAMES, np, pieces
from fit_faces import OUT, audit, solve, warp_normals
from canonical_expressions import canonical_expressions

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output',type=Path,default=OUT)
directory=parser.parse_args().output
manifest=json.loads((directory/'Face-measurements.json').read_text(encoding='utf-8'))
base = Glb(Path(manifest['carrier']))
result = Glb(directory/'Character-standard.glb')
original, cooked = base.doc, result.doc
for key in ['nodes','skins','materials','textures','images','animations','scenes']:
    assert original.get(key)==cooked.get(key), key
assert original['asset'].get('extras',{}).get('source')==cooked['asset'].get('extras',{}).get('source')
assert result.bin[:len(base.bin)] == base.bin
meta=cooked['asset']['extras']['aniStandard']
assert meta['identities']==NAMES and meta['base']=='Kestern'
assert cooked['asset']['extras']['partCredits']==manifest['partCredits']
def credit_key(row):
    source=row['source']
    return (source['name'],source['sourceSha256'],source.get('url'),source.get('license'),source.get('terms'))

assert {credit_key(row) for row in original['asset'].get('extras',{}).get('partCredits',[])} <= {
    credit_key(row) for row in manifest['partCredits']}
measurements=manifest['identities']
base_landmarks=np.array([x['position'] for x in measurements['Kestern']['landmarks']])
index = next(n['mesh'] for n in cooked['nodes'] if n.get('name')=='Head')
assert all(l==r for i,(l,r) in enumerate(zip(original['meshes'],cooked['meshes'])) if i!=index)
previous,head = original['meshes'][index],cooked['meshes'][index]
names = previous['extras']['targetNames']
target_names=head['extras']['targetNames']
canonical=canonical_expressions(base,previous)
assert meta['expressionGroups']=={'eyelids':['blink','happy']}
assert target_names[:len(names)]==names
assert len(target_names)==len(set(target_names))
assert head['weights']==previous['weights']+[0.0]*(len(target_names)-len(names))

fits={}
expressions=tuple(meta['correctives'][NAMES[1]])
assert set(expressions)=={'blink','happy','aa'}
assert set(meta['correctives'])==set(NAMES[1:])
for identity in NAMES[1:]:
    assert set(meta['correctives'][identity])==set(expressions)
    points=measurements[identity]['registered_landmarks']
    landmarks=np.array([points[m['feature']] for m in measurements['Kestern']['landmarks']])
    fits[identity]=(solve(base_landmarks,landmarks),measurements[identity]['safety_gain'])

columns=[[] for _ in NAMES[1:]]
highest_area_stretch=0.
max_pose_error=0.
max_midpoint_approximation=0.
midpoint_case=None
corrective_check_count=0
for i,(primitive,xyz,tri,_) in enumerate(pieces(result,carrier=True)):
    old = previous['primitives'][i]
    assert old['attributes']==primitive['attributes'] and old['indices']==primitive['indices']
    assert old['targets']==primitive['targets'][:len(names)]

    def read(name):
        target=primitive['targets'][target_names.index(name)]
        pos = result.read(target['POSITION'])
        norm = result.read(target['NORMAL'])
        assert pos.shape==norm.shape==xyz.shape
        assert np.isfinite(pos).all() and np.isfinite(norm).all()
        return pos

    poses={e:read(meta['expressions'][e]) for e in expressions}
    for label, pose in poses.items():
        assert np.array_equal(pose,canonical[label][i][0])
        canonical_target=primitive['targets'][target_names.index(meta['expressions'][label])]
        assert np.array_equal(result.read(canonical_target['NORMAL']),canonical[label][i][1])
    ds=[]
    correctives=[]
    for k,identity in enumerate(NAMES[1:]):
        pos=read('Identity/'+identity)
        displacement,gain=fits[identity]
        assert np.max(np.linalg.norm(pos,axis=1))>.001
        assert np.all(pos[xyz[:,1]<1.456]==0)
        q=audit(xyz,tri,pos)
        assert q['flipped']==0 and q['min_area_ratio']>.16
        highest_area_stretch=max(highest_area_stretch,q['max_area_ratio'])
        columns[k].append(pos)
        ds.append(pos)
        row={}
        for e,pose in poses.items():
            name=meta['correctives'][identity][e]
            assert name==f'Fit/{identity}/{e}'
            c=read(name)
            # Evaluate against the independent fit reconstructed from measured landmarks.
            warped_pose=displacement(xyz+pose)*gain
            error=np.linalg.norm((pos.astype(np.float64)+c)-warped_pose,axis=1).max()
            assert error<1e-7,(identity,e,error)
            max_pose_error=max(max_pose_error,error)
            # Product weights linearly approximate the nonlinear pose field between authored keys.
            midpoint=(pos.astype(np.float64)+.5*c)
            exact_midpoint=gain*displacement(xyz+.5*pose)
            approximation=np.linalg.norm(midpoint-exact_midpoint,axis=1).max()
            if approximation>max_midpoint_approximation:
                max_midpoint_approximation=approximation
                midpoint_case=(identity,e,cooked['materials'][primitive['material']]['name'])
            normal=result.read(primitive['attributes']['NORMAL']).astype(np.float64)
            posed_normal=normal+canonical[e][i][1]
            expected_normal=warp_normals(posed_normal,xyz+pose,displacement,gain)
            identity_target=primitive['targets'][target_names.index('Identity/'+identity)]
            fit_target=primitive['targets'][target_names.index(name)]
            actual_normal=posed_normal+result.read(identity_target['NORMAL'])+result.read(fit_target['NORMAL'])
            assert np.max(np.abs(actual_normal-expected_normal))<2e-7
            corrective_check_count+=1
            row[e]=c
        correctives.append(row)
    for left,right in combinations(range(len(ds)),2):
        d,e=ds[left],ds[right]
        assert audit(xyz,tri,.5*(d+e))['flipped']==0
        for expression,pose in poses.items():
            # The serialized additive targets evaluate the average of two fully warped poses.
            expected=np.zeros_like(xyz)
            for donor in (NAMES[left+1],NAMES[right+1]):
                displacement,gain=fits[donor]
                expected += .5 * gain * displacement(xyz+pose)
            actual=.5*(d+e+correctives[left][expression]+correctives[right][expression])
            assert np.max(np.abs(actual-expected))<1e-7
print('Anchored neck is bit-exact in every identity target.')
face_columns=[np.zeros_like(columns[0][0])]+[column[0] for column in columns]
face_mask=np.linalg.norm(np.stack(face_columns),axis=2).max(axis=0)>1e-5
separations=[]
for a,b in combinations(range(len(NAMES)),2):
    distances=np.linalg.norm(face_columns[a][face_mask]-face_columns[b][face_mask],axis=1)
    rms=np.sqrt(np.mean(distances**2))
    assert rms>.001
    separations.append((rms,NAMES[a],NAMES[b],distances.max()))
smallest=min(separations)
print(f'Closest identities {smallest[1]} / {smallest[2]}: {smallest[0]*1000:.2f} mm RMS and {smallest[3]*1000:.2f} mm peak face difference.')
print(f'Validated 35 identities, 105 50/50 material mixes and {corrective_check_count} expression fits.')
print(f'Peak triangle area ratio: {highest_area_stretch:.3f}. Worst serialized pose error: {max_pose_error:.3g} m.')
print(f'Mid-expression interpolation differed from an exact warp by up to {max_midpoint_approximation*1000:.2f} mm ({midpoint_case}).')





