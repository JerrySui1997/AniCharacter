"""Fit the original Telimia or Kuchencier hair to Kestern.

Run under Blender with --python-exit-code 1; see hair.md for examples.
"""
import argparse
import io
import sys
import tarfile
import tempfile
import zipfile
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_TARGET = ROOT / 'output/Kestern/Kestern.glb'
ARCHIVES = {
    'Telimia': ROOT / 'assets/local/morph-sources/Telimia/telimia-original-work.zip',
    'Kuchencier': ROOT / 'assets/local/morph-sources/Kuchencier/Kuchencier_Ver1.00.zip',
}


def zip_member(archive, suffix):
    matches = [entry for entry in archive.infolist() if entry.filename.endswith(suffix)]
    if len(matches) != 1:
        raise ValueError(f'Expected exactly one {suffix}, got {len(matches)}')
    return archive.read(matches[0])


def stage_source(name, archive_path, stage):
    with zipfile.ZipFile(archive_path) as archive:
        if name == 'Telimia':
            path = stage / 'Telimia.glb'
            path.write_bytes(zip_member(archive, 'source/charTelimia_007.glb'))
            return path, None
        package = zip_member(archive, '.unitypackage')
        atlas = stage / 'hair.png'
        atlas.write_bytes(zip_member(archive, '/TEX/Kuchencier_hair_BaseColor.png'))
    with tarfile.open(fileobj=io.BytesIO(package), mode='r:gz') as unity:
        choices = []
        for member in unity.getmembers():
            if member.name.endswith('/pathname'):
                value = unity.extractfile(member).read().decode('utf-8')
                if value == 'Assets/Model/Kuchencier_for_Unity.fbx':
                    choices.append(member.name.rsplit('/', 1)[0] + '/asset')
        if len(choices) != 1:
            raise ValueError('Could not identify the original Unity FBX')
        path = stage / 'Kuchencier.fbx'
        path.write_bytes(unity.extractfile(choices[0]).read())
    return path, atlas


def transform_hair(obj, source_anchor, target_anchor, scale):
    for modifier in list(obj.modifiers):
        if modifier.type == 'ARMATURE':
            obj.modifiers.remove(modifier)
    obj.matrix_world.translation = target_anchor + scale * (obj.matrix_world.translation - source_anchor)
    obj.matrix_world = obj.matrix_world @ Matrix.Scale(scale, 4)


def remove_outline_faces(obj):
    indices = {i for i, material in enumerate(obj.data.materials)
               if material and material.name.startswith('FullBlack')}
    mesh = bmesh.new()
    mesh.from_mesh(obj.data)
    bmesh.ops.delete(mesh, geom=[face for face in mesh.faces if face.material_index in indices], context='FACES')
    bmesh.ops.delete(mesh, geom=[vertex for vertex in mesh.verts if not vertex.link_faces], context='VERTS')
    mesh.to_mesh(obj.data)
    mesh.free()
    obj.data.update()


def set_kuchencier_atlas(obj, atlas):
    material = obj.data.materials[0]
    material.use_nodes = True
    nodes = material.node_tree.nodes
    nodes.clear()
    shader = nodes.new('ShaderNodeBsdfPrincipled')
    output = nodes.new('ShaderNodeOutputMaterial')
    texture = nodes.new('ShaderNodeTexImage')
    texture.image = bpy.data.images.load(str(atlas))
    material.node_tree.links.new(texture.outputs['Color'], shader.inputs['Base Color'])
    material.node_tree.links.new(shader.outputs['BSDF'], output.inputs['Surface'])


def run(name, archive_path, target, destination):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(target))
    existing = set(bpy.data.objects)
    with tempfile.TemporaryDirectory(prefix='anicharacter-hair-') as temp:
        source, atlas = stage_source(name, archive_path, Path(temp))
        if name == 'Telimia':
            bpy.ops.import_scene.gltf(filepath=str(source))
            names = ['NurbsPath.007', 'NurbsPath.009', 'NurbsPath.016']
            source_anchor = Vector((0, -.044, 1.537))
            target_anchor = Vector((0, -.021, 1.541))
            scale = .85
        else:
            bpy.ops.import_scene.fbx(filepath=str(source), use_anim=False)
            names = ['hair']
            source_anchor = Vector((0, -.048, 1.397))
            target_anchor = Vector((0, -.021, 1.551))
            scale = 1.05
        imported = set(bpy.data.objects) - existing
        hair = []
        for name_in_scene in names:
            found = [obj for obj in imported if obj.name == name_in_scene and obj.type == 'MESH']
            if len(found) != 1:
                raise ValueError(f'Expected one mesh {name_in_scene}, got {len(found)}')
            obj = found[0]
            transform_hair(obj, source_anchor, target_anchor, scale)
            if name == 'Telimia':
                remove_outline_faces(obj)
            else:
                set_kuchencier_atlas(obj, atlas)
            hair.append(obj)
        for obj in bpy.context.selected_objects:
            obj.select_set(False)
        for obj in hair:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = hair[0]
        destination.parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.export_scene.gltf(filepath=str(destination), export_format='GLB',
                                  use_selection=True, export_animations=False, export_skins=False)
    print(f'Exported {name} hair: {destination}', flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('name', choices=ARCHIVES)
    parser.add_argument('--archive', type=Path)
    parser.add_argument('--target', type=Path, default=DEFAULT_TARGET)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
    destination = args.output or ROOT / f'assets/local/standardized/hair/{args.name}.glb'
    run(args.name, (args.archive or ARCHIVES[args.name]).resolve(), args.target.resolve(), destination.resolve())


if __name__ == '__main__':
    main()
