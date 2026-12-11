from pathlib import Path
import io
import json
import struct
import numpy as np

NAMES = ['Kestern', 'Mishu', 'Cyber Girl', 'Audrey', 'Eri', 'Kuchencier', 'Lan', 'Telimia']
DONORS = Path('assets/local/morph-sources')
BASE = Path('output/Kestern/Kestern.glb')
CACHE = Path('.cache/standardize')
SIZE = 350
DTYPES = {5126:'<f4',5121:'u1',5123:'<u2',5125:'<u4'}
WIDTHS = {'VEC2':2,'VEC3':3,'VEC4':4,'SCALAR':1}

class Glb:
    def __init__(self, path):
        self.path = path
        data = path.read_bytes()
        size = struct.unpack_from('<I', data, 12)[0]
        self.doc = json.loads(data[20:20+size])
        self.bin = bytearray(data[28+size:])

    def view(self, index):
        v = self.doc['bufferViews'][index]
        start = v.get('byteOffset',0)
        return memoryview(self.bin)[start:start+v['byteLength']]

    def read(self, index):
        a = self.doc['accessors'][index]
        d = np.dtype(DTYPES[a['componentType']])
        w = WIDTHS[a['type']]
        v = self.view(a['bufferView'])
        stride = self.doc['bufferViews'][a['bufferView']].get('byteStride',d.itemsize*w)
        return np.ndarray((a['count'],w),d,buffer=v,offset=a.get('byteOffset',0),strides=(stride,d.itemsize)).copy()

    def texture(self, primitive):
        from PIL import Image

        mat = self.doc['materials'][primitive['material']]
        pbr = mat.get('pbrMetallicRoughness',{})
        factor = np.asarray(pbr.get('baseColorFactor',[1,1,1,1]))
        ti = pbr.get('baseColorTexture')
        if not ti:
            return None, factor, mat.get('alphaMode','OPAQUE')
        t = self.doc['textures'][ti['index']]
        im = self.doc['images'][t['source']]
        return np.asarray(Image.open(io.BytesIO(self.view(im['bufferView']))).convert('RGBA')), factor, mat.get('alphaMode','OPAQUE')

    def append_delta(self, delta):
        delta = np.ascontiguousarray(delta,dtype='<f4')
        self.bin.extend(b'\0' * ((-len(self.bin)) % 4))
        v = self.doc['bufferViews']
        a = self.doc['accessors']
        v.append(dict(buffer=0, byteOffset=len(self.bin), byteLength=delta.nbytes))
        self.bin.extend(delta.tobytes())
        a.append(dict(bufferView=len(v)-1,componentType=5126,count=len(delta),type='VEC3',
                      min=delta.min(axis=0).tolist(),max=delta.max(axis=0).tolist()))
        return len(a)-1

    def save(self,path):
        self.doc['buffers'][0]['byteLength'] = len(self.bin)
        j = json.dumps(self.doc,ensure_ascii=False,separators=(',',':')).encode()
        j += b' ' * ((-len(j)) % 4)
        b = self.bin + b'\0' * ((-len(self.bin)) % 4)
        path.write_bytes(struct.pack('<4sII',b'glTF',2,28+len(j)+len(b)) +
                         struct.pack('<I4s',len(j),b'JSON') + j +
                         struct.pack('<I4s',len(b),b'BIN\0') + b)

def local_transform(node):
    if 'matrix' in node:
        return np.asarray(node['matrix']).reshape((4,4)).T
    x,y,z,w = node.get('rotation',[0,0,0,1])
    rot = np.array([[1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w)],
                    [2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w)],
                    [2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)]])
    m = np.eye(4)
    m[:3,:3] = rot * node.get('scale',[1,1,1])
    m[:3,3] = node.get('translation',[0,0,0])
    return m

def pieces(glb, carrier=False):
    nodes = glb.doc['nodes']
    parents = {child:i for i,n in enumerate(nodes) for child in n.get('children',[])}
    for i,n in enumerate(nodes):
        if 'mesh' not in n or carrier and n.get('name') != 'Head':
            continue
        m = local_transform(n)
        cursor = i
        while cursor in parents:
            cursor = parents[cursor]
            m = local_transform(nodes[cursor]) @ m
        for primitive in glb.doc['meshes'][n['mesh']]['primitives']:
            a = primitive['attributes']
            pos = glb.read(a['POSITION']) @ m[:3,:3].T + m[:3,3]
            yield primitive,pos,glb.read(primitive['indices']).reshape(-1,3),glb.read(a['TEXCOORD_0'])

def load(name):
    path = next((DONORS/name).glob('*-face.glb'))
    return Glb(path)

def frame(items):
    pos = np.vstack([p for _,p,_,_ in items])
    small,big = pos.min(axis=0),pos.max(axis=0)
    # Equal orthographic scale in both projections, with the same source center.
    return (small+big)/2, max(big[0]-small[0],big[1]-small[1]) / (SIZE-36)

def raster(glb, items, center, scale, side=False, layers=None):
    from PIL import Image

    zbuf = np.full((SIZE,SIZE), -np.inf)
    color = np.full((SIZE,SIZE,3),31,dtype=np.uint8)
    for primitive,xyz,indices,uv in items:
        tex,factor,alpha = glb.texture(primitive)
        double_sided = glb.doc['materials'][primitive['material']].get('doubleSided',False)
        screen = (xyz[:,[2,1,0] if side else [0,1,2]] - center[[2,1,0] if side else [0,1,2]])
        screen[:,:2] = screen[:,:2] / scale * [1,-1] + SIZE/2
        for idx in indices:
            a,b,c = screen[idx]
            mn = np.maximum(np.floor(np.minimum(np.minimum(a,b),c)[:2]).astype(int),0)
            mx = np.minimum(np.ceil(np.maximum(np.maximum(a,b),c)[:2]).astype(int),SIZE-1)
            if np.any(mx<mn):
                continue
            den = (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])
            if abs(den)<1e-7 or (not double_sided and (den>0 if not side else den<0)):
                continue
            x,y = np.meshgrid(np.arange(mn[0],mx[0]+1),np.arange(mn[1],mx[1]+1))
            u = ((x-a[0])*(c[1]-a[1])-(y-a[1])*(c[0]-a[0])) / den
            v = ((b[0]-a[0])*(y-a[1])-(b[1]-a[1])*(x-a[0])) / den
            depth = a[2] + (b[2]-a[2])*u+(c[2]-a[2])*v
            mask = (u>=-1e-6)&(v>=-1e-6)&(u+v<=1.000001)&(depth>zbuf[y,x])
            if not np.any(mask):
                continue
            sx,sy = x[mask],y[mask]
            if tex is not None:
                tuv = uv[idx]
                st = tuv[0] + u[mask,None]*(tuv[1]-tuv[0]) + v[mask,None]*(tuv[2]-tuv[0])
                st = ((st % 1)*[tex.shape[1],tex.shape[0]]).astype(int)
                rgba = tex[st[:,1],st[:,0]] * np.r_[factor[:3]**(1/2.2),factor[3]]
            else:
                rgba = np.broadcast_to(255*np.r_[factor[:3]**(1/2.2),factor[3]],(len(sx),4))
            keep = rgba[:,3]>100 if alpha!='OPAQUE' else np.ones(len(sx),dtype=bool)
            color[sy[keep],sx[keep]] = rgba[keep,:3].clip(0,255)
            zbuf[sy[keep],sx[keep]] = depth[mask][keep]
            if layers is not None:
                layers[sy[keep],sx[keep]] = primitive['material']
    return Image.fromarray(color),zbuf

def survey():
    from PIL import Image, ImageDraw

    CACHE.mkdir(parents=True, exist_ok=True)
    for name in NAMES:
        glb = load(name)
        items = list(pieces(glb))
        center,scale = frame(items)
        print(name,center,scale,flush=True)
        sheet = Image.new('RGB',(SIZE*2,SIZE))
        for side in (False,True):
            im,depth = raster(glb,items,center,scale,side)
            draw = ImageDraw.Draw(im)
            for v in range(25,SIZE,25):
                draw.line((v,0,v,SIZE), fill=(65,74,82),width=1)
                draw.line((0,v,SIZE,v), fill=(65,74,82),width=1)
                draw.text((v+2,2),str(v),fill='white')
                draw.text((2,v+2),str(v),fill='white')
            sheet.paste(im,(int(side)*SIZE,0))
        sheet.save(CACHE/(name+'.png'))

if __name__=='__main__':
    survey()




