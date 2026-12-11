"""Create loss-minimized staging GLBs from original Blender/FBX assets."""
from pathlib import Path
from zipfile import ZipFile
import sys
import bpy

ROOT=Path.cwd()
SOURCES=ROOT/'assets/local/morph-sources'
CACHE=ROOT/'.cache/standardize/models'

TEXTURES={
 'Eri': {
  'Body_M':'Taitsu_BaseColor.png','face_M':'Face_BaseColor.png','Hair_M':'Hair_BaseColor.png',
  'jacket_M':'jacket_low_jacket_M_BaseColor.png','Komono_M':'komono_low3_Komono_M_BaseColor.png',
  'Shoes_M':'Shoes_BaseColor.png','Underwear_M':'Underwear_BaseColor.png',
  'MiniCEB_M':'MiniCEBSP_BaseColor.png','CEB_M1':'CEBlow_Power_Color.png','lambert2':'CEBlow_Shield_Color.png',
 },
 'Audrey': {
  'Audery_Eye_mat':'Audrey_Body_Basecolor.png','Audrey_Body_mat':'Audrey_Body_Basecolor.png',
  'Audrey_BodyBase_mat':'Audrey_BodyBase_Basecolor.png','Audrey_Accessory_mat':'Audrey_Accessory_Basecolor.png',
  'Audrey_Hair_mat':'Audrey_Hair_Basecolor.png','Audrey_Dress_mat':'Audrey_Dress_Basecolor.png',
  'Audery_Shoes_mat':'Audrey_Shoes_Basecolor.png',
 },
 'Lan': {
  'Material.006':'body.png','Material.007':'boots.png','Material.008':'wear.png','Material.009':'face.png',
  'Material.010':'hair.png','LanEarring':'earring.png','LanUnderwear':'body.png',
 },
 'Kuchencier': {'M_cloths':'Kuchencier_cloth_BaseColor.png','M_hair':'Kuchencier_hair_BaseColor.png',
               'M_outer':'Kuchencier_Outer_BaseColor.png','M_KuchencierFace':'Kuchencier_face_BaseColor.png',
               'KuchencierBody':'Kuchencier_body_noCloth.png'},
}

def unzip_matches(archive, requested, output):
    output.mkdir(parents=True,exist_ok=True)
    with ZipFile(archive) as z:
        for member in z.infolist():
            name=Path(member.filename).name
            if name in requested:
                (output/name).write_bytes(z.read(member))

def material_image(material, image, alpha=False):
    nodes=material.node_tree.nodes
    links=material.node_tree.links
    shader=next(n for n in nodes if n.type=='BSDF_PRINCIPLED')
    for dest in ('Base Color','Alpha'):
        for link in list(shader.inputs[dest].links):
            links.remove(link)
    tex=nodes.new('ShaderNodeTexImage')
    tex.image=image
    links.new(tex.outputs['Color'],shader.inputs['Base Color'])
    if alpha:
        links.new(tex.outputs['Alpha'],shader.inputs['Alpha'])
    shader.inputs['Metallic'].default_value=0
    shader.inputs['Roughness'].default_value=.81

def stage(name):
    materials=TEXTURES.get(name,{})
    own=CACHE/name
    own.mkdir(parents=True,exist_ok=True)
    if name=='Eri':
        unzip_matches(SOURCES/'Eri/Eri_Ver1.05.zip',set(materials.values())|{'Eri.fbx'},own)
        path=own/'Eri.fbx'
    elif name=='Cyber Girl':
        path=SOURCES/'Cyber Girl/CyberGirl.fbx'
    elif name=='Mishu':
        path=SOURCES/'Mishu/Mishu.blend'
    elif name=='Audrey':
        unzip_matches(SOURCES/'Audrey/Audrey.zip',set(materials.values())|{'Audrey.fbx'},own)
        path=own/'Audrey.fbx'
    elif name=='Lan':
        unzip_matches(SOURCES/'Lan/Lan1.1.zip',set(materials.values())|{'lan.fbx'},own)
        path=own/'lan.fbx'
    elif name=='Kuchencier':
        import tarfile,io
        archive=SOURCES/'Kuchencier/Kuchencier_Ver1.00.zip'
        unzip_matches(archive,set(materials.values()),own)
        path=own/'Kuchencier_for_Unity.fbx'
        with ZipFile(archive) as z:
            package=next(n for n in z.namelist() if n.endswith('.unitypackage'))
            with tarfile.open(fileobj=io.BytesIO(z.read(package)),mode='r:gz') as t:
                path.write_bytes(t.extractfile('75fdf4cf48f32a84aad17952f51cd8d4/asset').read())
    else:
        raise ValueError(name)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    if name=='Mishu':
        bpy.ops.wm.open_mainfile(filepath=str(path),load_ui=False)
    else:
        bpy.ops.import_scene.fbx(filepath=str(path),use_anim=False)
    meshes=[o for o in bpy.context.scene.objects if o.type=='MESH']
    if name=='Mishu':
        meshes=[o for o in meshes if any(m.type=='ARMATURE' for m in o.modifiers) and not o.hide_render]
        for mat in bpy.data.materials:
            nodes=mat.node_tree.nodes
            old=nodes.get('Base Color')
            if not old or old.type!='TEX_IMAGE':
                continue
            links=mat.node_tree.links
            shader=nodes.new('ShaderNodeBsdfPrincipled')
            shader.inputs['Roughness'].default_value=.82
            links.new(old.outputs['Color'],shader.inputs['Base Color'])
            normal=nodes.get('Atlas Normal Map')
            if normal:
                links.new(normal.outputs['Normal'],shader.inputs['Normal'])
            output=next(n for n in nodes if n.type=='OUTPUT_MATERIAL')
            links.new(shader.outputs['BSDF'],output.inputs['Surface'])
    if name=='Eri':
        # The source cheek decal is an optional expression overlay, separate from the neutral head.
        meshes=[o for o in meshes if o.name!='M_Cheek']
    if name=='Kuchencier':
        # Use the pre-cut body authored for wearing the outfit, not overlapping replacement meshes.
        meshes=[o for o in meshes if o.name!='Body_base']
        for obj in meshes:
            if obj.name in ('Body_hide','leg'):
                mat=bpy.data.materials.get('KuchencierBody') or obj.data.materials[0].copy()
                mat.name='KuchencierBody'
                obj.data.materials[0]=mat
    if name=='Lan':
        for object_name,mat_name in [('earring','LanEarring'),('underwear','LanUnderwear')]:
            obj=bpy.data.objects[object_name]
            if not len(obj.data.materials):
                mat=bpy.data.materials.new(mat_name)
                mat.use_nodes=True
                obj.data.materials.append(mat)
    for m in {m for o in meshes for m in o.data.materials if m}:
        if m.name in materials:
            file=own/materials[m.name]
            if file.is_file():
                image=bpy.data.images.load(str(file),check_existing=True)
                material_image(m,image)
            else:
                print('MISSING MAP',m.name,file,flush=True)
        # Missing Unreal links are omitted. Keep the source material factor and partition.
        for node in list(m.node_tree.nodes):
            if node.type=='TEX_IMAGE' and (not node.image or not node.image.size[0]):
                m.node_tree.nodes.remove(node)
    rigs={m.object for o in meshes for m in o.modifiers if m.type=='ARMATURE' and m.object}
    bpy.ops.object.select_all(action='DESELECT')
    for rig in rigs:
        rig.hide_set(False)
        rig.select_set(True)
        rig.animation_data_clear()
        rig.data.pose_position='REST'
    for o in meshes:
        o.hide_viewport=False
        o.hide_set(False)
        o.select_set(True)
        o.animation_data_clear()
        keys=o.data.shape_keys
        if keys:
            keys.animation_data_clear()
            for key in list(keys.key_blocks)[1:]:
                if not (name=='Lan' and key.name=='boots'):
                    key.value=0
    bpy.context.view_layer.update()
    print('VISIBLE MESHES',[(o.name,len(o.data.vertices)) for o in meshes],flush=True)
    return bpy.ops.export_scene.gltf(filepath=str(own/'raw.glb'),export_format='GLB',use_selection=True,
             export_extras=False,export_animations=False,export_skins=True,export_rest_position_armature=True,
             export_all_influences=True,export_morph=True,export_morph_normal=True,export_def_bones=(name=='Mishu'))

if __name__=='__main__':
    stage(sys.argv[-1])



