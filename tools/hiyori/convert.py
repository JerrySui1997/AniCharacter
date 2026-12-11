import argparse, hashlib, json, re, struct, sys, tempfile

import bpy
import numpy as np
from pathlib import Path
from mathutils import Quaternion, Vector

parser=argparse.ArgumentParser(description='Convert HENGE’s CC0 Mizunashi Hiyori FBX to a portable editor GLB.')
parser.add_argument('--source-dir',required=True,type=Path,help='Pinned MizunashiHiyori_202409 directory with FBX and Texture subdirectories')
parser.add_argument('--output',required=True,type=Path,help='Output GLB file')
args=parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
download=args.source_dir.resolve()
output=args.output.resolve()
source_fbx=download/'FBX/mizunashi2024.fbx'
source_sha='052789d550cafb6bf7179496cd3f2cf585d3e1784d83d8e99b7855061e024393'
if hashlib.sha256(source_fbx.read_bytes()).hexdigest() != source_sha:
    raise ValueError('This converter expects the SHA-256-pinned HENGE FBX version.')
output.parent.mkdir(parents=True,exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=str(source_fbx))
public_meshes = {
    'ma_Face_Hiyori': ('Face', 'head', ('Face', 'ExpressionOverlay', 'Hair')),
    'mCOS_ac': ('Outdoor Gear', 'accessory', ('OutdoorGear', 'Visor')),
    'mCOS_in1': ('Layer 1', 'garment', ('Layer1',)),
    'mCOS_in2': ('Layer 2', 'garment', ('Layer2',)),
    'mCOS_we1': ('Outerwear', 'garment', ('Outerwear',)),
    'mCOS_we2': ('Outdoor Clothing', 'garment', ('OutdoorClothing',)),
}
bone_names={'Hips':'hips','Spine':'spine','Chest':'chest','Neck':'neck','Head':'head','Eye_L':'leftEye','Eye_R':'rightEye'}
for suffix, side in [('L','left'),('R','right')]:
    for segment in ['Shoulder','Upper Arm','Lower Arm','Hand','Upper Leg','Lower Leg','Foot','Toe']:
        canonical = 'Toes' if segment == 'Toe' else segment.replace(' ','')
        bone_names[f'{segment}.{suffix}'] = side + canonical
    for finger in ['Thumb','Index','Middle','Ring','Little']:
        for segment in ['Proximal','Intermediate','Distal']:
            canonical = {'Proximal':'Metacarpal','Intermediate':'Proximal'}.get(segment,segment) if finger=='Thumb' else segment
            bone_names[f'{finger} {segment}.{suffix}'] = side + finger + canonical
rig=bpy.data.objects['Armature']
for name, canonical in bone_names.items():
    rig.data.bones[name].name=canonical
    for mesh_name in public_meshes:
        groups=bpy.data.objects[mesh_name].vertex_groups
        if name in groups:
            groups[name].name=canonical
for obj in list(bpy.data.objects):
    if obj.type=='MESH' and obj.name not in public_meshes:
        bpy.data.objects.remove(obj,do_unlink=True)

textures={p.name:bpy.data.images.load(str(p),check_existing=True) for p in (download/'Texture').glob('*AlbedoTransparency.png')}
textures['blendTexture_hiyori.png']=bpy.data.images.load(str(download/'Texture/blendTexture_hiyori.png'),check_existing=True)
slots={
    'Face':('Face','OPAQUE'), 'Skin':('Face','OPAQUE'), 'Iris':('Face','OPAQUE'), 'Lashes':('Face','OPAQUE'), 'ExpressionOverlay':('blend','BLEND'), 'Hair':('hair','OPAQUE'),
    'OutdoorGear':('Bag','OPAQUE'), 'Visor':(None,'BLEND'), 'Layer1':('wear','OPAQUE'),
    'Layer2':('wear','OPAQUE'), 'Outerwear':('wear','OPAQUE'), 'OutdoorClothing':('wear','OPAQUE'),
}
def material_for(surface):
    key,_=slots[surface]
    mat=bpy.data.materials.new(surface)
    mat.use_nodes=True
    mat.use_backface_culling=False
    bsdf=mat.node_tree.nodes.get('Principled BSDF')
    bsdf.inputs['Roughness'].default_value=.79
    if key:
        filename='blendTexture_hiyori.png' if key=='blend' else next(n for n in textures if f'_{key}_' in n)
        tex=mat.node_tree.nodes.new('ShaderNodeTexImage')
        tex.image=textures[filename]
        mat.node_tree.links.new(tex.outputs['Color'],bsdf.inputs['Base Color'])
        if key=='blend':
            mat.node_tree.links.new(tex.outputs['Alpha'],bsdf.inputs['Alpha'])
    else:
        bsdf.inputs['Base Color'].default_value=(.009,.018,.002,.59)
        bsdf.inputs['Alpha'].default_value=.59
    return mat

for obj_name, (_,part,surface_names) in public_meshes.items():
    o=bpy.data.objects[obj_name]
    o['partSlot']=part
    o['surface']=surface_names[0]
    for index,surface in enumerate(surface_names):
        o.data.materials[index]=material_for(surface)

face=bpy.data.objects['ma_Face_Hiyori']
uv=face.data.uv_layers.active.data
for surface in ['Skin','Iris','Lashes']:
    face.data.materials.append(material_for(surface))
for poly in face.data.polygons:
    if poly.material_index != 0:
        continue
    coordinates=[uv[i].uv for i in poly.loop_indices]
    u=sum(coord.x for coord in coordinates)/len(coordinates)
    u=u%1
    v=sum(coord.y for coord in coordinates)/len(coordinates)
    h=(face.matrix_world @ poly.center).z
    if h<1.25:
        poly.material_index=3
    elif .638<u<.988 and .647<v<.869:
        poly.material_index=4
    elif .65<u<.991 and .92<v<.975:
        poly.material_index=5

# Per-corner shading approximates the original lilToon reference while keeping
# the artist's original textures and independent editing surfaces.
keylight=Vector((.56,-.75,.48)).normalized()
def lerp(lo, hi, val):
    t=max(0,min(1,(val-lo)/(hi-lo)))
    return t*t*(3-2*t)

face_normal_path=next((download/'Texture').glob('*_Face_*_Normal.png'))
normal_image=bpy.data.images.load(str(face_normal_path),check_existing=True)
normal_image.colorspace_settings.name='Non-Color'
normal_pixels=np.empty(len(normal_image.pixels),dtype=np.float32)
normal_image.pixels.foreach_get(normal_pixels)
normal_pixels=normal_pixels.reshape(normal_image.size[1],normal_image.size[0],4)
for name in public_meshes:
    obj=bpy.data.objects[name]
    if obj is face:
        obj.data.calc_loop_triangles()
        tangents={}
        for tri in obj.data.loop_triangles:
            p0,p1,p2=(obj.data.vertices[i].co for i in tri.vertices)
            t0,t1,t2=(uv[i].uv for i in tri.loops)
            d1,d2=t1-t0,t2-t0
            den=d1.x*d2.y-d1.y*d2.x
            if abs(den)<1e-8: continue
            tangent=((p1-p0)*d2.y-(p2-p0)*d1.y)/den
            bitangent=((p2-p0)*d1.x-(p1-p0)*d2.x)/den
            for loop_index in tri.loops:
                tangents[loop_index]=(tangent.normalized(),bitangent.normalized())
    colors=obj.data.color_attributes.new(name='Audition shading',type='FLOAT_COLOR',domain='CORNER')
    transform=obj.matrix_world.to_3x3().inverted().transposed()
    for poly in obj.data.polygons:
        surface=re.sub(r'\.\d+$','',obj.data.materials[poly.material_index].name)
        for loop in poly.loop_indices:
            corner=obj.data.corner_normals[loop].vector
            if obj is face and surface=='Face' and loop in tangents:
                use=obj.data.loops[loop]
                tex=uv[loop].uv
                tx=int((tex.x%1)*(normal_image.size[0]-1))
                ty=int((tex.y%1)*(normal_image.size[1]-1))
                nx,ny,nz=normal_pixels[ty,tx,:3]*2-1
                tangent,bitangent=tangents[loop]
                corner=(corner*max(.4,float(nz))+tangent*float(nx)*.65+bitangent*float(ny)*.65).normalized()
            normal=(transform @ corner).normalized()
            ndl=normal.dot(keylight)
            if surface in ['Face','Skin']:
                amount=lerp(.30,.73,ndl)
                shade=tuple(a+(b-a)*amount for a,b in zip((.69,.46,.40),(.99,.94,.89)))
            elif surface=='Hair':
                amount=lerp(.26,.67,ndl)
                shade=tuple(a+(b-a)*amount for a,b in zip((.34,.36,.33),(.54,.60,.54)))
            elif surface=='Lashes':
                shade=(.65,.52,.49)
            elif surface in ['Iris','ExpressionOverlay','Visor']:
                shade=(1,1,1)
            else:
                amount=lerp(.21,.45,ndl)
                shade=(.63+.23*amount,.58+.25*amount,.56+.25*amount)
            colors.data[loop].color=(*shade,1)

keys=face.data.shape_keys.key_blocks
basis=keys['Basis']
for key in keys:
    key.value=0
for name, originals in {
    'blink':['blend_face_eye_blink'], 'blinkLeft':['eyeBlinkLeft'], 'blinkRight':['eyeBlinkRight'],
    'aa':['vrc.v_aa'], 'happy':['blend_face_mouth_niko'], 'joy':['blend_face_mouth_joy','blend_face_eye_joy'],
    'browTilt':['blend_brow_out_L','blend_brow_out_R'], 'pupilSize':['blend_Eye_daisyo'],
    'eyeScale':['eyeWideLeft','eyeWideRight'],
}.items():
    k=face.shape_key_add(name=name,from_mix=False)
    for i,v in enumerate(k.data):
        v.co=basis.data[i].co+sum((keys[source].data[i].co-basis.data[i].co for source in originals),Vector((0,0,0)))
k=face.shape_key_add(name='jawTaper',from_mix=False)
head=rig.matrix_world @ rig.data.bones['head'].head_local
for i,v in enumerate(k.data):
    x,depth,h=face.matrix_world @ basis.data[i].co
    y=h-head.z
    influence=max(0,1-abs(y+.005)/.065)
    v.co=basis.data[i].co+face.matrix_world.to_3x3().inverted() @ Vector((-x*.11*influence,0,0))
for key in keys:
    key.value=0
with tempfile.TemporaryDirectory(prefix='hiyori-gltf-',dir=output.parent) as temp:
    intermediate=Path(temp)/'source.glb'
    bpy.ops.export_scene.gltf(filepath=str(intermediate),export_format='GLB',export_extras=True,
                             export_vertex_color='NAME',export_vertex_color_name='Audition shading',
                             export_skins=True,export_morph=True,export_morph_normal=False,export_animations=False)
    raw=intermediate.read_bytes()
length=struct.unpack_from('<I',raw,12)[0]
j=json.loads(raw[20:20+length])
if 'KHR_materials_unlit' not in j.setdefault('extensionsUsed',[]):
    j['extensionsUsed'].append('KHR_materials_unlit')
for m in j['materials']:
    m.setdefault('extensions',{})['KHR_materials_unlit']={}
    m['name']=re.sub(r'\.\d+$','',m['name'])
    m['alphaMode']=slots[m['name']][1]
    if m['name']=='Visor':
        m['pbrMetallicRoughness']['baseColorFactor']=[.009,.018,.002,.59]
j['asset']['generator']='AniCharacter Hiyori audition (source FBX via Blender)'
j['extras']={'source':{'author':'ひみこ / HENGE','model':'Mizunashi Hiyori','license':'CC0-1.0','licenseUrl':'https://creativecommons.org/publicdomain/zero/1.0/','url':'https://booth.pm/en/items/6120660','terms':'https://booth.pm/en/items/6120660','sourceSha256':source_sha,'fixtureCommit':'4c3c5ed51137466bac26a2cb28687cb527fb2e73'}}
j['extras']['palette']={'skinColor':'#ffdeca','eyeColor':'#dd4775','hairColor':'#8e3627','hairAccent':'#a94b32','shirtColor':'#d28720','jacketColor':'#c47b16'}
j['extras']['paletteSurfaces']={'skinColor':['Face','Skin'],'eyeColor':['Iris'],'hairColor':['Hair'],'hairAccent':[],'shirtColor':['Layer1','Layer2'],'jacketColor':['Outerwear','OutdoorClothing']}
j['asset']['extras']=j['extras']
# Move the different source material surfaces into named mesh nodes while retaining
# the exporter-generated shared skeleton and all source morph accessors.
for i,node in enumerate(j['nodes'].copy()):
    if 'mesh' not in node: continue
    mesh=j['meshes'][node['mesh']]
    if len(mesh['primitives'])<=1: continue
    skin=node['skin']
    primitives=list(mesh['primitives'])
    for n, primitive in enumerate(primitives):
        surface=j['materials'][primitive['material']]['name']
        if n==0:
            mesh['primitives']=[primitive]
            node['extras']['surface']=surface
            continue
        sub_mesh={**mesh,'name':surface,'primitives':[primitive]}
        child={'name':surface,'mesh':len(j['meshes']),'skin':skin,
               'extras':{'surface':surface,'partSlot':{'Hair':'hair','Skin':'body'}.get(surface,node['extras']['partSlot'])}}
        j['meshes'].append(sub_mesh)
        # Skeleton placement belongs to the armature. The mesh object is an identity child.
        parent=next((p for p in j['nodes'] if i in p.get('children',[])),None)
        (parent['children'] if parent else j['scenes'][0]['nodes']).append(len(j['nodes']))
        for attr in ['translation','rotation','scale','matrix']:
            if attr in node: child[attr]=node[attr]
        j['nodes'].append(child)

# Blender attaches mesh objects and the skeleton under the same identity
# armature container. Promote only the identity skinned children to scene
# roots. Global skeleton transforms, joint lists and bind matrices stay exact.
for parent in j['nodes']:
    movable=[index for index in parent.get('children',[]) if 'skin' in j['nodes'][index]]
    if not movable:
        continue
    if any(prop in parent for prop in ('translation','rotation','scale','matrix')):
        raise ValueError('Unexpected non-identity skinned mesh parent')
    for index in movable:
        if any(prop in j['nodes'][index] for prop in ('translation','rotation','scale','matrix')):
            raise ValueError('Unexpected non-identity skinned mesh transform')
    parent['children']=[index for index in parent['children'] if index not in movable]
    j['scenes'][0]['nodes'].extend(movable)

# The paint overlay is already encoded in standard sRGB. Remove only the
# redundant sRGB ICC metadata that glTF validators flag. Pixels, IDAT chunks
# and alpha are copied byte for byte.
bin_length=struct.unpack_from('<I',raw,20+length)[0]
binary=bytearray(raw[28+length:28+length+bin_length])
for image in j['images']:
    if image['name'] != 'blendTexture_hiyori':
        continue
    view=j['bufferViews'][image['bufferView']]
    offset=view.get('byteOffset',0)
    png=binary[offset:offset+view['byteLength']]
    clean=bytearray(png[:8])
    pos=8
    while pos+12<=len(png):
        size=struct.unpack_from('>I',png,pos)[0]
        end=pos+size+12
        if png[pos+4:pos+8]==b'iCCP':
            if not png[pos+8:end-4].startswith(b'sRGB IEC61966-2.1\0'):
                raise ValueError('Unexpected ICC profile in Hiyori expression overlay')
        else:
            clean.extend(png[pos:end])
        pos=end
    if len(clean)<len(png):
        binary[offset:offset+len(clean)]=clean
        binary[offset+len(clean):offset+len(png)]=b'\0'*(len(png)-len(clean))
        view['byteLength']=len(clean)

data=json.dumps(j,separators=(',',':')).encode()
data+=b' '*(-len(data)%4)
tail=struct.pack('<I4s',len(binary),b'BIN\0')+binary
output.write_bytes(struct.pack('<4sIII4s',b'glTF',2,20+len(data)+len(tail),len(data),b'JSON')+data+tail)
print('WROTE',output,output.stat().st_size)
