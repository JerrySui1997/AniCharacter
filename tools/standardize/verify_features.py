"""Measure eye and lip layers through the serialized face identity/pose weights."""
from pathlib import Path
from itertools import combinations
import json
from face_glb import Glb, NAMES, SIZE, frame, np, pieces, raster
from PIL import Image

def prepare(path):
    glb=Glb(path)
    items=list(pieces(glb,carrier=True))
    mesh=next(m for m in glb.doc['meshes'] if 'Identity/Mishu' in m.get('extras',{}).get('targetNames',[]))
    names=mesh['extras']['targetNames']
    meta=glb.doc['asset']['extras']['aniStandard']
    targets={}
    for name in names:
        if name.startswith(('Identity/','Expression/','Fit/')):
            index=names.index(name)
            targets[name]=[glb.read(p['targets'][index]['POSITION']) for p,_,_,_ in items]
    return glb,items,meta,targets

def positions(source, mix, expression=None, amount=0):
    glb,items,meta,targets=source
    values={}
    active=expression if isinstance(expression,dict) else {expression:amount} if expression else {}
    for name,weight in mix.items():
        if name!='Kestern':
            values['Identity/'+name]=weight
            for key,strength in active.items():
                values[meta['correctives'][name][key]]=weight*strength
    for key,strength in active.items():
        values[meta['expressions'][key]]=strength
    return [(p,x+sum(targets[k][i]*w for k,w in values.items()),tr,uv) for i,(p,x,tr,uv) in enumerate(items)]

def ratio(w,h):
    return w / max(h,1e-9)

def eye_metrics(original,pose,glb):
    surfaces={glb.doc['materials'][p['material']]['name']:(x,q)
              for (p,x,_,_),(_,q,_,_) in zip(original,pose)}
    results=[]
    for side in (-1,1):
        eye,warped=surfaces['Eyes']
        aperture,warped_aperture=surfaces['EyeTr']
        glint,warped_glint=surfaces['EyesHighlights']
        brows,warped_brows=surfaces['EyeBrows']
        s=eye[:,0]*side>0
        a=aperture[:,0]*side>0
        g=glint[:,0]*side>0
        # Upper garnish and eye-line sections of the author's combined lash/brow part.
        b=(brows[:,0]*side>0)&(brows[:,1]>1.565)
        iris0=eye[s].mean(axis=0)
        iris1=warped[s].mean(axis=0)
        aperture0=aperture[a].mean(axis=0)
        aperture1=warped_aperture[a].mean(axis=0)
        def size(positions, mask):
            # Principal widths in screen plane factor out anatomical canthus roll.
            eig=np.linalg.eigvalsh(np.cov(positions[mask,:2].T))
            return np.sqrt(eig[::-1])
        dims0=size(eye,s)
        dims1=size(warped,s)
        stretch=dims1/dims0
        drift=abs(ratio(*stretch)-1)
        glint_shift=np.linalg.norm((warped_glint[g].mean(axis=0)-iris1)-(glint[g].mean(axis=0)-iris0))
        iris_center_offset=np.linalg.norm((iris1-aperture1)-(iris0-aperture0))
        brow_gap=warped_brows[b,1].mean()-aperture1[1]
        results.append(dict(iris_aspect_drift=drift, iris_min_scale=stretch.min(), iris_max_scale=stretch.max(),
                            glint_relative_shift_m=glint_shift, iris_aperture_shift_m=iris_center_offset,brow_gap_m=brow_gap))
    return results

def shape_metrics(original,pose,lip):
    _,x,tri,_=original[0]
    q=pose[0][1]
    region=(np.abs(x[:,0]-lip[0])<.031)&(np.abs(x[:,1]-lip[1])<.022)&(x[:,2]>.038)
    edges=np.unique(np.sort(tri[:,[0,1,1,2,0,2]].reshape(-1,2),axis=1),axis=0)
    edges=edges[np.all(region[edges],axis=1)]
    pre=np.linalg.norm(x[edges[:,0]]-x[edges[:,1]],axis=1)
    post=np.linalg.norm(q[edges[:,0]]-q[edges[:,1]],axis=1)
    lr=post[pre>.0001]/pre[pre>.0001]
    return dict(lip_edge_min_scale=lr.min(),lip_edge_max_scale=lr.max())

def scans(source,lip):
    glb,items,_,_=source
    results=[]
    expression_modes=[(None,0),('blink',.5),('blink',1),('happy',.5),('happy',1),('aa',.5),('aa',1)]
    mixes=[{a:1} for a in NAMES]+[{a:.5,b:.5} for a,b in combinations(NAMES,2)]
    for mix in mixes:
        for expression,strength in expression_modes:
            pos=positions(source,mix,expression,strength)
            posed=positions(source,{},expression,strength)
            mouth=shape_metrics(posed,pos,lip)
            for side,eye in zip(('screen left','screen right'),eye_metrics(posed,pos,glb)):
                results.append(dict(mix=mix,expression=expression or 'neutral',strength=strength,side=side,**eye,**mouth))
    return results

def largest_component(mask):
    cells={tuple(x) for x in np.argwhere(mask)}
    biggest=0
    while cells:
        pending=[cells.pop()]
        size=0
        while pending:
            y,x=pending.pop()
            size+=1
            for point in ((y-1,x),(y+1,x),(y,x-1),(y,x+1)):
                if point in cells:
                    cells.remove(point)
                    pending.append(point)
        biggest=max(biggest,size)
    return biggest

def render_acceptance(source,lip):
    glb,items,_,_=source
    center,scale=frame(items)
    materials={m['name']:i for i,m in enumerate(glb.doc['materials'])}
    x=round((lip[0]-center[0])/scale+SIZE/2)
    y=round(-(lip[1]-center[1])/scale+SIZE/2)
    mixes=[{a:1} for a in NAMES]
    mixes += [{'Lan':.5,'Telimia':.5},{'Cyber Girl':.5,'Mishu':.5},{name:1/len(NAMES) for name in NAMES}]
    conditions=[]
    for mix in mixes:
        row={'mix':mix}
        for e,amount in ((None,0),('blink',1),('happy',1),('aa',.5),('aa',1),('blink-aa',1)):
            active={'blink':1,'aa':1} if e=='blink-aa' else e
            layers=np.full((SIZE,SIZE),-1,dtype=np.int16)
            image,_=raster(glb,positions(source,mix,active,amount),center,scale,layers=layers)
            iris=(layers==materials['Eyes']) | (layers==materials['EyesHighlights'])
            label='aa-half' if e=='aa' and amount==.5 else e or 'neutral'
            row[label]={'iris_pixels':[int(b.sum()) for b in np.split(iris,2,axis=1)]}
            if e in ('aa','blink-aa'):
                color=np.asarray(image,dtype=np.int16)[y-20:y+25,x-34:x+35]
                r,g,b=np.moveaxis(color,-1,0)
                pink=(r-g>47)&(r-b>19)&(r>85)
                area=int(pink.sum())
                largest=largest_component(pink)
                row[label].update(opening_pixels=area,opening_contiguous=largest/max(area,1))
        conditions.append(row)
    return conditions

def proof(old,new,out):
    before=prepare(old)
    after=prepare(new)
    manifest=json.loads(new.with_name('Face-measurements.json').read_text(encoding='utf-8'))
    lip=np.array(manifest['identities']['Kestern']['landmarks'][16]['position'])
    previous=scans(before,lip)
    current=scans(after,lip)
    metrics={
        k:mode(current,key=lambda r:r[k])
        for k,mode in [('iris_aspect_drift',max),('iris_min_scale',min),('iris_max_scale',max),
                       ('glint_relative_shift_m',max),('iris_aperture_shift_m',max),('brow_gap_m',min),
                       ('lip_edge_min_scale',min),('lip_edge_max_scale',max)]
    }
    for k,row in metrics.items():
        mode=min if k in ('iris_min_scale','brow_gap_m','lip_edge_min_scale') else max
        print(k,round(mode(previous,key=lambda r:r[k])[k],4),'->',round(row[k],4),row['mix'],row['expression'])
    assert metrics['iris_aspect_drift']['iris_aspect_drift'] < .10
    assert metrics['iris_min_scale']['iris_min_scale'] > .83
    assert metrics['iris_max_scale']['iris_max_scale'] < 1.16
    assert metrics['glint_relative_shift_m']['glint_relative_shift_m'] < .002
    assert metrics['iris_aperture_shift_m']['iris_aperture_shift_m'] < .0015
    assert metrics['brow_gap_m']['brow_gap_m'] >= .025
    assert metrics['lip_edge_min_scale']['lip_edge_min_scale'] > .7
    assert metrics['lip_edge_max_scale']['lip_edge_max_scale'] < 1.55
    rendered=render_acceptance(after,lip)
    (out/'feature-validation.json').write_text(json.dumps(dict(cases=len(current)//2,worst=metrics,before=previous,after=current,rendered=rendered),indent=2),encoding='utf-8')
    for row in rendered:
        print('VISIBILITY',row)
        assert min(row['neutral']['iris_pixels']) > 180
        for blink in ('blink','happy','blink-aa'):
            for closed,opened in zip(row[blink]['iris_pixels'],row['neutral']['iris_pixels']):
                assert closed < opened * .05, (row['mix'],blink,closed,opened)
        assert row['aa']['opening_pixels'] > 90
        assert row['aa']['opening_contiguous'] > .88
        assert row['blink-aa']['opening_contiguous'] > .88
        assert abs(row['blink-aa']['opening_pixels']-row['aa']['opening_pixels']) < 20
        assert .83 < row['aa-half']['opening_contiguous']
        assert 20 < row['aa-half']['opening_pixels'] < row['aa']['opening_pixels']
    # Four deliberately difficult identity combinations, varied expressions, exact same camera.
    samples=[
        ({'Cyber Girl':1},None,0),
        ({'Audrey':1},'aa',1),
        ({'Lan':.5,'Telimia':.5},'blink',1),
        ({'Kuchencier':.5,'Mishu':.5},'happy',1),
    ]
    from PIL import ImageDraw
    sheet=Image.new('RGB',(SIZE*4,SIZE*2+34),'#1f1f1f')
    labels=ImageDraw.Draw(sheet)
    center,scale=frame(after[1])
    for column,(mix,e,weight) in enumerate(samples):
        label=' + '.join(mix)+' / '+(e or 'neutral')
        labels.text((column*SIZE+8,7),label,fill='white')
        for row,source in enumerate((before,after)):
            rgba,_=raster(source[0],positions(source,mix,e,weight),center,scale)
            sheet.paste(rgba,(column*SIZE,27+row*SIZE))
        labels.text((column*SIZE+8,42),'Before',fill='white')
        labels.text((column*SIZE+8,SIZE+42),'After',fill='white')
    sheet.save(out/'feature-before-after.png')
    return metrics

if __name__=='__main__':
    import argparse
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--before',type=Path,required=True)
    parser.add_argument('--after',type=Path,required=True)
    parser.add_argument('--output',type=Path,required=True)
    options=parser.parse_args()
    proof(options.before,options.after,options.output)

