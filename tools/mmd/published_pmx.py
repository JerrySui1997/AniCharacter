"""Read the model, bind pose and authored facial morphs from a published PMX archive."""
import io
import struct
import zipfile
from pathlib import Path

import numpy as np


class Reader:
    def __init__(self, data):
        self.stream = io.BytesIO(data)

    def read(self, count):
        result = self.stream.read(count)
        if len(result) != count:
            raise ValueError("Incomplete PMX record")
        return result

    def values(self, fmt):
        return struct.unpack('<' + fmt, self.read(struct.calcsize('<' + fmt)))

    def one(self, fmt):
        return self.values(fmt)[0]

    def text(self):
        return self.read(self.one('i')).decode(self.encoding, errors='replace')


def filename(entry):
    if entry.flag_bits & 0x800:
        return entry.filename
    try:
        raw = entry.filename.encode('cp437')
    except UnicodeEncodeError:
        return entry.filename
    for codec in ('gbk', 'utf8', 'cp932'):
        try:
            return raw.decode(codec)
        except UnicodeDecodeError:
            pass
    return entry.filename


def read_archive(archive, cache):
    with zipfile.ZipFile(archive) as doc:
        entries = {filename(item).replace('\\','/'):item for item in doc.infolist() if not item.is_dir()}
        name = max((s for s in entries if s.lower().endswith('.pmx')),key=lambda s:entries[s].file_size)
        model = parse(doc.read(entries[name]))
        cache.mkdir(parents=True, exist_ok=True)
        entries_lower = {s.lower():s for s in entries}
        textures = []
        for i, path in enumerate(model['textures']):
            target = path.replace('\\','/').removeprefix('./').lower()
            match = entries_lower.get(target)
            if match is None:
                match = next((s for s in entries if s.lower().endswith('/'+target)),None)
            if match is None:
                match = next((s for s in entries if s.lower().rsplit('/',1)[-1] == target.rsplit('/',1)[-1]),None)
            if match:
                dest = cache / (f'{i:02d}-' + Path(match).name)
                dest.write_bytes(doc.read(entries[match]))
                textures.append(dest)
            else:
                textures.append(None)
        model['images'] = textures
        model['archive_model'] = name
    return model


def parse(data):
    r=Reader(data)
    if r.read(4)!=b'PMX ':
        raise ValueError('Expected PMX')
    version=r.one('f')
    enc,ext,vi,ti,mi,bi,moi,ri,*_=r.read(r.one('B'))
    r.encoding='utf-16-le' if enc==0 else 'utf8'
    names=[r.text() for _ in range(4)]
    signed={1:'b',2:'h',4:'i'}
    tex_id,bone_id=signed[ti],signed[bi]
    count=r.one('i')
    xyz=np.empty((count,3),dtype=float)
    normals=np.empty_like(xyz)
    uv=np.empty((count,2),dtype=float)
    ids=np.full((count,4),-1,dtype=np.int32)
    weights=np.zeros((count,4),dtype=float)
    edges=np.zeros(count)
    for i in range(count):
        vals=r.values('8f')
        xyz[i],normals[i],uv[i]=vals[:3],vals[3:6],vals[6:8]
        r.read(16*ext)
        wt=r.one('B')
        if wt==0:
            ids[i,0]=r.one(bone_id);weights[i,0]=1.
        elif wt in (1,3):
            ids[i,:2]=r.values(bone_id*2);w=r.one('f');weights[i,:2]=(w,1.-w)
            if wt==3:
                r.read(36)
        elif wt in (2,4):
            ids[i]=r.values(bone_id*4);weights[i]=r.values('4f')
        else:
            raise ValueError(f'Unknown weight {wt}')
        edges[i]=r.one('f')
    size=r.one('i')
    faces=np.frombuffer(r.read(vi*size),dtype='<u'+str(vi)).astype(np.int32).reshape(-1,3)
    textures=[r.text() for _ in range(r.one('i'))]
    materials=[]
    start=0
    for index in range(r.one('i')):
        name,en=r.text(),r.text()
        diffuse=r.values('4f');specular=r.values('3f');shine=r.one('f');ambient=r.values('3f')
        flags=r.one('B');edge_color=r.values('4f');edge_size=r.one('f')
        texture=r.one(tex_id);sphere=r.one(tex_id);sphere_mode=r.one('B')
        toon_shared=r.one('B');toon=r.one('B' if toon_shared else tex_id)
        memo=r.text();end=start+r.one('i')//3
        materials.append(dict(id=index,name=name,en=en,diffuse=diffuse,spec=specular,shine=shine,
            ambient=ambient,flags=flags,edge_color=edge_color,edge_size=edge_size,texture=texture,
            sphere=sphere,sphere_mode=sphere_mode,toon=toon,start=start,end=end))
        start=end
    assert start==len(faces)
    bones=[]
    for index in range(r.one('i')):
        name,en=r.text(),r.text()
        head=r.values('3f');parent=r.one(bone_id);rank=r.one('i');flags=r.one('H')
        tail=r.one(bone_id) if flags&1 else r.values('3f')
        inherit=r.values(bone_id+'f') if flags&0x300 else None
        if flags&0x400:r.read(12)
        if flags&0x800:r.read(24)
        if flags&0x2000:r.read(4)
        if flags&0x20:
            r.read(bi+8)
            for _ in range(r.one('i')):
                r.read(bi)
                if r.one('B'):r.read(24)
        bones.append(dict(name=name,en=en,head=head,parent=parent,tail=tail,inherit=inherit,flags=flags))
    morphs=[]
    for _ in range(r.one('i')):
        name,en=r.text(),r.text()
        panel,kind=r.values('BB');n=r.one('i')
        if kind==1:
            stride=np.dtype([('id','<u'+str(vi)),('delta','<f4',(3,))])
            m=np.frombuffer(r.read(stride.itemsize*n),dtype=stride)
            morphs.append((name,m['id'].astype(int),m['delta'].astype(float)))
        else:
            chunks={0:moi+4,2:bi+28,3:vi+16,4:vi+16,5:vi+16,6:vi+16,7:vi+16,8:mi+1+112,9:moi+4,10:ri+25}
            if kind not in chunks:raise ValueError(f'Unknown PMX morph {kind}')
            r.read(chunks[kind]*n)
    return dict(title=names[0],credits=names[2],version=version,xyz=xyz,normals=normals,uv=uv,
                faces=faces,bone_ids=ids,weights=weights,edge_weight=edges,textures=textures,
                materials=materials,bones=bones,morphs=morphs)

