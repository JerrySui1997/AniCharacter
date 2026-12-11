"""Bake measured donor identities into Kestern's unchanged vertex order."""
from face_glb import BASE, CACHE, SIZE, Glb, NAMES, frame, load, np, pieces, raster
from pathlib import Path
from PIL import Image
from provenance import credit, sha, source_path
from canonical_expressions import canonical_expressions, read_delta
from face_features import coherent_features, smoothstep
import argparse
import json

OUT = Path('assets/local/standardized')
# Coordinates on the generated orthographic evidence, top-left origin in each panel.
# Right-hand landmarks are measured on the symmetric neutral side and paired at matching left x.
# Column one is the front projection; column two is the right profile.
# These selections snap to the nearest rendered donor geometry and are kept reproducible.
PIXELS = {
 # inner/out canthus, upper/lower rim, brow, cheek, jaw, lip corner, median lips,
 # nose tip and chin side-profile; cheek and jaw are anatomical surface points.
 'Kestern': [(201,193),(250,189),(223,178),(225,214),(226,151),(255,223),(229,254),(188,255),(174,255),(296,219),(259,282)],
 'Mishu': [(191,120),(221,118),(202,111),(205,128),(205,98),(233,145),(218,174),(194,173),(175,172),(261,145),(236,199)],
 'Cyber Girl': [(201,197),(265,181),(231,179),(232,204),(238,148),(268,228),(237,290),(196,284),(175,286),(311,250),(263,329)],
 'Audrey': [(199,221),(264,202),(226,199),(228,225),(226,179),(262,244),(238,285),(191,287),(175,291),(320,250),(267,327)],
 'Eri': [(199,213),(263,209),(228,199),(227,233),(228,178),(261,248),(240,288),(196,286),(175,288),(318,250),(274,328)],
 'Kuchencier': [(201,184),(258,180),(226,167),(226,202),(226,144),(255,226),(235,267),(191,259),(175,260),(310,227),(266,301)],
 'Lan': [(201,206),(276,194),(226,191),(228,217),(228,163),(267,239),(241,285),(194,284),(175,287),(318,245),(276,328)],
 'Telimia': [(200,208),(267,203),(225,193),(226,235),(227,163),(268,240),(243,282),(189,290),(174,291),(313,252),(275,327)],
}
PAIRED = ['innerCanthus','outerCanthus','upperLid','lowerLid','brow','cheek','jaw','lipCorner']
KEYS = [key + side for key in PAIRED for side in ('.R','.L')] + ['upperLip','noseTip','chin']
ALIASES = {'blink':'EyeCloseNeutral','blinkLeft':'EyeCloseNeutral.L','blinkRight':'EyeCloseNeutral.R',
           'aa':'A','ih':'I','ee':'E','oh':'O','happy':'EyeCloseHappy','browUp':'BSuprise','browDown':'BPurpose'}

def snapped(anchor, vertices, scale, planar):
    # Prefer visible surface points and snap to actual neutral vertices where available.
    # The ray collision itself stays valid in sparse areas, e.g. the Cyber Girl facial cage.
    distance = np.linalg.norm((vertices-anchor) * (np.array([1,1,.45]) if planar else [1,1,1]),axis=1)
    idx = int(distance.argmin())
    return (vertices[idx], 'vertex') if distance[idx] < 5*scale else (anchor,'surfaceRay')

def measured(name):
    glb = load(name)
    items = list(pieces(glb))
    center,scale = frame(items)
    vertices = np.vstack([xyz for _,xyz,_,_ in items])
    marker = PIXELS[name]
    _,front = raster(glb,items,center,scale)
    _,side = raster(glb,items,center,scale,True)
    def sample(depth,x,y,profile=False):
        local = np.argwhere(np.isfinite(depth[max(0,y-5):y+6,max(0,x-5):x+6]))
        if not len(local):
            raise ValueError(f'{name}: landmark {(x,y)} lies off the face')
        dist = np.linalg.norm(local-[5,5],axis=1)
        yy,xx = local[dist.argmin()] + [y-5,x-5]
        u,v = (xx-SIZE/2)*scale, -(yy-SIZE/2)*scale
        # Median landmarks use the contour projection. Pin sagittal x to neutral center.
        source = np.array([depth[yy,xx],v,u] if profile else [u,v,depth[yy,xx]])+center
        if profile:
            source[0] = center[0]
        xyz,kind = snapped(source,vertices,scale,not profile)
        return xyz,kind,[int(xx),int(yy)]
    line = [sample(front,xs,y) for x,y in marker[:8] for xs in (x,SIZE-x)]
    line += [sample(front,*marker[8]), *(sample(side,*p,True) for p in marker[9:])]
    return glb.path, np.array([x for x,_,_ in line]), [
        {'feature':key,'geometry':mode,'pixel':pixel,'view':'profile' if i>=17 else 'front','position':pos.tolist()}
        for i,(key,(pos,mode,pixel)) in enumerate(zip(KEYS,line))]

def register(source, base):
    def origin(points):
        return points[:8].mean(axis=0)
    def distances(points):
        return np.array([np.linalg.norm(points[10]-points[11]),np.linalg.norm(points[4]-points[5]),
                         origin(points)[1]-points[-1,1]])
    scale = np.median(distances(base)/distances(source))
    return (source-origin(source))*scale+origin(base),float(scale)

def field(points, control, coef):
    # Broad overlapping smooth Gaussian influence; same displacement in every welded/UV-split copy.
    delta = points[:,None,:]-control[None,:,:]
    d = np.sum((delta / [.068,.064,.090]) ** 2,axis=2)
    return np.exp(-d) @ coef

def solve(base, target):
    target = target.copy()
    # Preserve the front facial scale, hair fit, eyes/mouth layering and rigid rear cranium.
    maximum = np.array([.030,.036,.025])
    desired = np.clip(target-base,-maximum,maximum)
    desired[:,2] *= .68
    control = np.vstack([base, [[-.055,1.468,.026],[.055,1.468,.026],[0,1.453,.05],
                                [-.07,1.60,.018],[.07,1.60,.018],[0,1.625,.038],
                                [-.065,1.53,-.050],[.065,1.53,-.050],[0,1.53,-.066]]])
    rhs = np.vstack([desired, np.zeros((len(control)-len(base),3))])
    kernels = np.exp(-np.sum(((control[:,None,:]-control)/[.068,.064,.090])**2,axis=2))
    coef = np.linalg.solve(kernels + np.eye(len(control))*.022,rhs)
    def displacement(points):
        # Freeze neck ring, posterior head and hairline where carrier garments/hair are retained.
        mask = smoothstep(1.456,1.497,points[:,1]) * (1-smoothstep(1.586,1.644,points[:,1]))
        mask *= smoothstep(-.047,.018,points[:,2])
        return field(points,control,coef) * mask[:,None]
    return coherent_features(base, target, displacement)

def audit(xyz, ind, delta):
    a,b,c = np.moveaxis(xyz[ind],1,0)
    u,v,w = np.moveaxis((xyz+delta)[ind],1,0)
    old = np.cross(b-a,c-a)
    new = np.cross(v-u,w-u)
    amag = np.linalg.norm(old,axis=1)
    mask = amag > 1e-10
    ratio = np.linalg.norm(new[mask],axis=1)/amag[mask]
    return dict(flipped=int((np.sum(old[mask]*new[mask],axis=1)<=0).sum()),
                min_area_ratio=float(ratio.min()),max_area_ratio=float(ratio.max()))

def warp_normals(base, xyz, displacement, gain):
    step = 1e-5
    jacobian = np.zeros((len(xyz),3,3))
    for axis in range(3):
        eps = np.eye(3)[axis]*step
        jacobian[:,:,axis] = (displacement(xyz+eps)-displacement(xyz-eps))*gain/(step*2)
    jacobian += np.eye(3)
    out = np.linalg.solve(jacobian.transpose(0,2,1),base[:,:,None])[:,:,0]
    out /= np.maximum(np.linalg.norm(out,axis=1,keepdims=True),1e-10)
    return out


def append_expressions(glb, head):
    names = head['extras']['targetNames']
    expressions = {}
    for key, targets in canonical_expressions(glb, head).items():
        name = f'Expression/{key}'
        expressions[key] = name
        assert len(targets) == len(head['primitives'])
        for p, (positions, normals) in zip(head['primitives'], targets):
            p['targets'].append({
                'POSITION': glb.append_delta(positions),
                'NORMAL': glb.append_delta(normals),
            })
        names.append(name)
        head['weights'].append(0.)
    return expressions


def append_correctives(glb, head, items, fits, expressions):
    names = head['extras']['targetNames']
    correctives = {name: {} for name in fits}
    for name, (displacement, gain) in fits.items():
        identity_index = names.index('Identity/' + name)
        for expression, target_name in expressions.items():
            native_index = names.index(target_name)
            fit_name = f'Fit/{name}/{expression}'
            for p, xyz, _, _ in items:
                target = p['targets'][native_index]
                pose = xyz + glb.read(target['POSITION'])
                n = glb.read(p['attributes']['NORMAL'])
                posed_normal = n + glb.read(target['NORMAL'])
                pose_delta = (displacement(pose) - displacement(xyz)) * gain
                identity_normal = glb.read(p['targets'][identity_index]['NORMAL'])
                normal_delta = warp_normals(posed_normal, pose, displacement, gain) - posed_normal - identity_normal
                assert np.isfinite(pose_delta).all() and np.isfinite(normal_delta).all()
                p['targets'].append({
                    'POSITION': glb.append_delta(pose_delta),
                    'NORMAL': glb.append_delta(normal_delta),
                })
            names.append(fit_name)
            head['weights'].append(0.)
            correctives[name][expression] = fit_name
    return correctives


def check_archived_head(glb, head):
    original=Glb(BASE)
    index=next(n['mesh'] for n in original.doc['nodes'] if n.get('name')=='Head')
    source=original.doc['meshes'][index]
    assert source['extras']['targetNames']==head['extras']['targetNames']
    assert source['weights']==head['weights']
    assert len(source['primitives'])==len(head['primitives'])
    for baseline,current in zip(source['primitives'],head['primitives']):
        assert set(baseline['attributes'])==set(current['attributes'])
        for name,accessor in baseline['attributes'].items():
            assert np.array_equal(original.read(accessor),glb.read(current['attributes'][name])), name
        assert np.array_equal(original.read(baseline['indices']),glb.read(current['indices']))
        assert len(baseline['targets'])==len(current['targets'])
        for earlier,later in zip(baseline['targets'],current['targets']):
            assert earlier.keys()==later.keys()
            for kind,accessor in earlier.items():
                assert np.array_equal(read_delta(original,accessor),read_delta(glb,later[kind])),kind


def bake(carrier, output):
    output.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(parents=True, exist_ok=True)
    CACHE.mkdir(parents=True, exist_ok=True)
    glb = Glb(carrier)
    items = list(pieces(glb,carrier=True))
    head_index = next(n['mesh'] for n in glb.doc['nodes'] if n.get('name')=='Head')
    head = glb.doc['meshes'][head_index]
    check_archived_head(glb,head)
    assert len(items)==len(head['primitives']) and all(
        np.allclose(xyz,glb.read(p['attributes']['POSITION'])) for p,xyz,_,_ in items)
    original_names = head['extras']['targetNames']
    credits = []
    fits = {}
    assert all(name in original_names for name in ALIASES.values())
    assert len(original_names) == len(head['weights'])
    frame_center,frame_scale=frame(items)
    preview = Image.new('RGB',(SIZE*4,SIZE*4))
    manifest = {'carrier':str(carrier),'carrier_sha256':sha(carrier),'identities':{},'native_expressions':ALIASES,
                'method':('Orthographic source landmarks on visible neutral geometry, paired across the neutral side. '
                          'Depth raycasts snap to donor vertices where the local mesh density permits. '
                          'Robust uniform size registration, then regularized Gaussian displacement with guarded '
                          'neck, scalp and back of head. An eye registration field locks adjoining lid, lash, iris and glint layers; '
                          'a registered lip field preserves vertical aperture. Both transition into the cheeks and jaw. '
                          'Facial material, rig and native expression deltas are Kestern authored. Three standard '
                          'expressions have per-identity corrective targets that evaluate the fit in the expression pose.') }
    for i,name in enumerate(NAMES):
        path,points,marks = measured(name)
        changes = ('Preserved Kestern’s authored head, face rig and expression geometry as the neutral identity carrier.'
                   if name == 'Kestern' else
                   'Measured the neutral donor face and fitted its geometry as a morph on the Kestern head. '
                   'The carrier retains its own topology, skin weights, textures and native expressions.')
        body = glb.doc['asset'].get('extras',{}).get('aniBody',{})
        if name=='Lan' and body.get('rigSource')=='Lan':
            changes += f" Also used the Lan skeleton and fitted surface as guides for {body['source']}."
        if name=='Lan' and body.get('source','').startswith('Lan'):
            changes += (' Also used Lan’s authored body mesh and weighting as StudioBody, aligned to Kestern’s '
                        'neck with matched collar topology and weights, keeping Lan’s native body skeleton.')
            if body.get('physique',{}).get('id')=='groza-study-v1':
                changes += ' Reshaped its rest proportions using Groza as a visual reference and revised the body shading.'
        row = credit(name, changes, donor_face=path)
        credits.append(row)
        manifest['identities'][name] = entry = {
            'source': str(source_path(name)),
            'source_sha256': row['source']['sourceSha256'],
            'donor_face': str(path),
            'donorFaceSha256': row['source']['donorFaceSha256'],
            'landmarks': marks,
        }
        if name=='Kestern':
            base=points
            shifted=items
            entry['target']='neutral residual'
        else:
            target,scale = register(points,base)
            displacement = solve(base,target)
            raw = [displacement(xyz) for _,xyz,_,_ in items]
            for gain in (1.,.9,.8,.7,.6,.5,.4,.3):
                qa = [audit(xyz,ind,d*gain) for (_,xyz,ind,_),d in zip(items,raw)]
                if all(q['flipped']==0 and q['min_area_ratio']>.16 and q['max_area_ratio']<5 for q in qa):
                    break
            else:
                raise ValueError(f'No acceptable displacements for {name}: {qa}')
            fits[name] = (displacement, gain)
            entry.update(target='Identity/'+name, registration_scale=scale,safety_gain=gain,primitives=[])
            shifted=[]
            for (p,xyz,indices,uv),d,q in zip(items,raw,qa):
                assert np.isfinite(d).all() and np.max(np.abs(d))>1e-5
                normal = glb.read(p['attributes']['NORMAL'])
                p['targets'].append({
                    'POSITION':glb.append_delta(d*gain),
                    'NORMAL':glb.append_delta(warp_normals(normal,xyz,displacement,gain)-normal),
                })
                entry['primitives'].append(dict(material=glb.doc['materials'][p['material']]['name'],
                    vertices=len(xyz), max_displacement_mm=float(np.linalg.norm(d*gain,axis=1).max()*1000),
                    **q))
                shifted.append((p,xyz+d*gain,indices,uv))
            original_names.append('Identity/'+name)
            head['weights'].append(0.0)
            entry['registered_landmarks'] = {k:p.tolist() for k,p in zip(KEYS,target)}
        for side in (False,True):
            image,_ = raster(glb,shifted,frame_center,frame_scale,side)
            preview.paste(image,((i%2*2+int(side))*SIZE,i//2*SIZE))
        print(name,entry.get('safety_gain','neutral'),flush=True)
    expressions = append_expressions(glb, head)
    correctives = append_correctives(glb, head, items, fits, expressions)
    extras = glb.doc['asset'].setdefault('extras',{})
    inherited_credits = extras.get('partCredits',[])
    seen_sources = {row['source']['sourceSha256'] for row in credits}
    credits.extend(row for row in inherited_credits if row.get('source',{}).get('sourceSha256') not in seen_sources)
    manifest['partCredits'] = credits
    manifest['standard_expressions'] = expressions
    manifest['expression_correctives'] = correctives
    extras['partCredits'] = credits
    extras['aniStandard'] = {
        'version':1,'base':'Kestern','identities':NAMES,'expressions':{**ALIASES, **expressions},
        'correctives':correctives,'expressionGroups':{'eyelids':['blink','happy']},
        'headNode':'Head','private':True}
    glb.save(output/'Character-standard.glb')
    (output/'Face-measurements.json').write_text(json.dumps(manifest,indent=2,ensure_ascii=False),encoding='utf-8')
    preview.save((CACHE if output==OUT else output)/'fit-check.png')

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--carrier',type=Path,default=OUT/'Body-carrier.glb')
    parser.add_argument('--output',type=Path,default=OUT)
    options=parser.parse_args()
    bake(options.carrier,options.output)





