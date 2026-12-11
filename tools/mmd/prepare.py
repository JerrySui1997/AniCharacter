"""Convert the locally supplied Groza PMX into a self-contained editor pack."""

import argparse
import base64
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import struct
import zipfile

import numpy as np
from PIL import Image

from face_shapes import face_targets
from published_pmx import filename, parse


SURFACES = {
    0: 'Face', 1: 'UpperTeeth', 2: 'LowerTeeth', 3: 'Tongue', 4: 'Mouth',
    5: 'Lashes', 6: 'Sclera', 7: 'Brows', 8: 'Iris', 10: 'Skin', 12: 'Dress',
    13: 'Lace', 14: 'Brocade', 15: 'Trim', 16: 'Stockings', 17: 'Ponytail', 18: 'Fringe',
}

TORSO = [
    ('hips', None, '腰'), ('spine', 'hips', '上半身'), ('chest', 'spine', '上半身2'),
    ('neck', 'chest', '首'), ('head', 'neck', '頭'),
]
DIRECTIONS = [('left', '左', 1), ('right', '右', -1)]
HAIR = [
    ('hairLeft', 'head', 'HairI1'), ('hairLeftTip', 'hairLeft', 'HairI17'),
    ('hairRight', 'head', 'HairH1'), ('hairRightTip', 'hairRight', 'HairH17'),
]
HEIGHT_METERS = 1.72
PMX_TO_GLTF = np.array([1, 1, -1])
ROOT = Path(__file__).resolve().parents[2]


def rig_definition():
    """Map the source joint labels to the editor's VRM-style names."""
    rig = TORSO.copy()
    for side, jp, _ in DIRECTIONS:
        rig.extend([
            (side + 'Eye', 'head', jp + '目'),
            (side + 'Shoulder', 'chest', jp + '肩'),
            (side + 'UpperArm', side + 'Shoulder', jp + '腕'),
            (side + 'LowerArm', side + 'UpperArm', jp + 'ひじ'),
            (side + 'Hand', side + 'LowerArm', jp + '手首'),
            (side + 'UpperLeg', 'hips', jp + '足'),
            (side + 'LowerLeg', side + 'UpperLeg', jp + 'ひざ'),
            (side + 'Foot', side + 'LowerLeg', jp + '足首'),
        ])
    return rig + HAIR


def rotation_between(source, target):
    """Rotate between nonopposed unit directions with a Rodrigues matrix."""
    first = source / np.linalg.norm(source)
    second = target / np.linalg.norm(target)
    cross = np.cross(first, second)
    cosine = np.dot(first, second)
    if cosine < -.99999:
        raise ValueError('The source arm unexpectedly points inward.')
    x, y, z = cross
    skew = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
    return np.eye(3) + skew + skew @ skew / (1 + cosine)


def t_pose(rig, source_positions):
    """Rotate each visible upper/lower arm to horizontal around its authored pivot."""
    positions = source_positions.copy()
    rotations = np.repeat(np.eye(3)[None], len(rig), axis=0)
    names = {name: index for index, (name, _, _) in enumerate(rig)}
    for side, _, sign in DIRECTIONS:
        arm, elbow, hand = [names[side + part] for part in ('UpperArm', 'LowerArm', 'Hand')]
        direction = np.array([sign, 0, 0])
        upper = source_positions[elbow] - source_positions[arm]
        lower = source_positions[hand] - source_positions[elbow]
        rotations[arm] = rotation_between(upper, direction)
        rotations[elbow] = rotations[hand] = rotation_between(lower, direction)
        positions[elbow] = positions[arm] + direction * np.linalg.norm(upper)
        positions[hand] = positions[elbow] + direction * np.linalg.norm(lower)
    return positions, rotations


def source_mapping(source, rig):
    """Fold extra PMX twist, finger, and clothing bones to the nearest retained parent."""
    names = {name: index for index, (name, _, _) in enumerate(rig)}
    by_label = {label: names[name] for name, _, label in rig}
    by_label['下半身'] = names['hips']
    for bone in source:
        label = bone['name']
        if label.startswith(('HairH', 'HairI', 'HairJ')) and label[5:].isdigit():
            side = 'Left' if label[4] == 'I' else 'Right'
            suffix = 'Tip' if int(label[5:]) >= 11 else ''
            by_label[label] = names['hair' + side + suffix]
    for bone in source:
        label = bone['name']
        if label.startswith('Hair') and label not in by_label:
            by_label[label] = names['head']
    mapping = []
    for index in range(len(source)):
        seen = set()
        while index >= 0 and index not in seen:
            label = source[index]['name']
            if label in by_label:
                break
            seen.add(index)
            index = source[index]['parent']
        mapping.append(by_label[source[index]['name']] if index >= 0 and index not in seen else names['hips'])
    return np.asarray(mapping, dtype=np.int64)


def fold_weights(doc, source_to_rig):
    """Keep normalized authored weights after merging equivalent source joints."""
    ids = np.zeros(doc['bone_ids'].shape, dtype='<u2')
    weights = np.zeros(doc['weights'].shape, dtype='<f4')
    for vertex, (source_ids, source_weights) in enumerate(zip(doc['bone_ids'], doc['weights'])):
        combined = {}
        for bone, value in zip(source_ids, source_weights):
            if bone >= 0 and value > 0:
                index = int(source_to_rig[bone])
                combined[index] = combined.get(index, 0) + value
        if not combined:
            combined[0] = 1
        total = sum(combined.values())
        for index, (joint, value) in enumerate(sorted(combined.items(), key=lambda item: -item[1])):
            ids[vertex, index] = joint
            weights[vertex, index] = value / total
    return ids, weights


def apply_bind_pose(points, normals, joints, weights, source, posed, rotations):
    """Bake the weighted source A-pose into the canonical T-pose mesh vertices."""
    transforms = rotations[joints]
    offsets = posed - np.einsum('nij,nj->ni', rotations, source)
    positions = np.einsum('nk,nkij,nj->ni', weights, transforms, points)
    positions += np.einsum('nk,nki->ni', weights, offsets[joints])
    directions = np.einsum('nk,nkij,nj->ni', weights, transforms, normals)
    lengths = np.linalg.norm(directions, axis=1)
    fallback = lengths < 1e-8
    directions[~fallback] /= lengths[~fallback, None]
    directions[fallback] = [0, 0, 1]
    return positions.astype('<f4'), directions.astype('<f4')


class BinaryGltf:
    """Write aligned buffer views, typed accessors and one embedded GLB payload."""

    TYPES = {'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16, 'SCALAR': 1}
    COMPONENTS = {'f': 5126, 'H': 5123, 'I': 5125}

    def __init__(self):
        self.payload = bytearray()
        self.json = {
            'asset': {'version': '2.0', 'generator': 'AniCharacter local PMX converter'},
            'scene': 0, 'scenes': [], 'nodes': [], 'meshes': [], 'skins': [],
            'images': [], 'materials': [], 'textures': [], 'bufferViews': [], 'accessors': [],
            'samplers': [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497}],
            'extensionsUsed': ['KHR_materials_unlit'],
        }

    def add(self, key, value):
        entries = self.json[key]
        entries.append(value)
        return len(entries) - 1

    def view(self, data, target=None):
        self.payload.extend(b'\0' * (-len(self.payload) % 4))
        view = {'buffer': 0, 'byteOffset': len(self.payload), 'byteLength': len(data)}
        if target is not None:
            view['target'] = target
        self.payload.extend(data)
        return self.add('bufferViews', view)

    def accessor(self, values, kind, *, target=None, bounds=False):
        values = np.ascontiguousarray(values).reshape(-1, self.TYPES[kind])
        if not values.size or not np.isfinite(values).all():
            raise ValueError(f'Expected finite values in {kind} accessor.')
        component = self.COMPONENTS[values.dtype.char]
        accessor = {
            'bufferView': self.view(values.tobytes(), target), 'componentType': component,
            'count': len(values), 'type': kind,
        }
        if bounds:
            accessor['min'] = values.min(axis=0).tolist()
            accessor['max'] = values.max(axis=0).tolist()
        return self.add('accessors', accessor)

    def encode(self):
        self.json['buffers'] = [{'byteLength': len(self.payload)}]
        manifest = json.dumps(self.json, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode()
        manifest += b' ' * (-len(manifest) % 4)
        binary = bytes(self.payload) + b'\0' * (-len(self.payload) % 4)
        return (
            struct.pack('<4sII', b'glTF', 2, 28 + len(manifest) + len(binary))
            + struct.pack('<I4s', len(manifest), b'JSON') + manifest
            + struct.pack('<I4s', len(binary), b'BIN\0') + binary
        )


def texture_entry(archive, files, model_name, texture_name):
    """Resolve a PMX texture within the archive without extracting files."""
    texture_name = texture_name.replace('\\', '/').removeprefix('./')
    exact = (PurePosixPath(model_name).parent / texture_name).as_posix().casefold()
    entries = {name.casefold(): value for name, value in files.items()}
    if exact in entries:
        return archive.read(entries[exact])
    basename = PurePosixPath(texture_name).name.casefold()
    matches = [entry for name, entry in entries.items() if PurePosixPath(name).name == basename]
    if len(matches) != 1:
        raise ValueError(f'Missing or ambiguous PMX texture {texture_name}.')
    return archive.read(matches[0])


def build_texture(gltf, source, name, *, lossless=False):
    """Retain source alpha and downsample embedded color maps to at most 1024 pixels."""
    with Image.open(io.BytesIO(source)) as original:
        image = original.convert('RGBA')
        alpha = image.getchannel('A').getextrema()[0] < 255
        if not alpha:
            image = image.convert('RGB')
        image.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
        stream = io.BytesIO()
        if alpha or lossless:
            image.save(stream, format='PNG', optimize=True)
            mime = 'image/png'
        else:
            image.save(stream, format='JPEG', quality=93, subsampling=0, optimize=True)
            mime = 'image/jpeg'
    image_id = gltf.add('images', {'name': name, 'bufferView': gltf.view(stream.getvalue()), 'mimeType': mime})
    return gltf.add('textures', {'sampler': 0, 'source': image_id}), alpha


def add_material(gltf, source, surface, texture):
    """Assign original diffuse color/alpha to a portable anime material."""
    texture_id, alpha = texture
    color = [min(1, max(0, value)) for value in source['diffuse']]
    material = {
        'name': surface, 'doubleSided': bool(source['flags'] & 1),
        'pbrMetallicRoughness': {
            'baseColorFactor': color, 'baseColorTexture': {'index': texture_id},
            'metallicFactor': 0, 'roughnessFactor': 1,
        },
        'extensions': {'KHR_materials_unlit': {}},
    }
    if alpha or color[3] < 1:
        material['alphaMode'] = 'BLEND'
    return gltf.add('materials', material)


def add_surface(gltf, doc, surface, source, material, arrays, scale):
    """Write one named, skinned material mesh using the original UV-indexed topology."""
    positions, normals, joints, weights, rest_positions, rest_normals = arrays
    triangles = doc['faces'][source['start']:source['end']]
    edges_a = rest_positions[triangles[:, 1]] - rest_positions[triangles[:, 0]]
    edges_b = rest_positions[triangles[:, 2]] - rest_positions[triangles[:, 0]]
    winding = (np.cross(edges_a, edges_b) * rest_normals[triangles].mean(axis=1)).sum(axis=1)
    nondegenerate = winding[np.abs(winding) > 1e-10]
    if len(nondegenerate) and np.median(nondegenerate) < 0:
        triangles = triangles[:, [0, 2, 1]]
    vertex_ids, inverse = np.unique(triangles, return_inverse=True)
    index_type = '<u2' if len(vertex_ids) <= 65536 else '<u4'
    primitive = {
        'material': material,
        'indices': gltf.accessor(inverse.astype(index_type), 'SCALAR', target=34963),
        'attributes': {
            'POSITION': gltf.accessor(positions[vertex_ids], 'VEC3', target=34962, bounds=True),
            'NORMAL': gltf.accessor(normals[vertex_ids], 'VEC3', target=34962),
            'TEXCOORD_0': gltf.accessor(doc['uv'][vertex_ids].astype('<f4'), 'VEC2', target=34962),
            'JOINTS_0': gltf.accessor(joints[vertex_ids], 'VEC4', target=34962),
            'WEIGHTS_0': gltf.accessor(weights[vertex_ids], 'VEC4', target=34962),
        },
    }
    mesh = {'name': surface, 'primitives': [primitive]}
    deltas = {
        name: values for name, values in face_targets(doc, surface, vertex_ids, scale).items()
        if np.any(values)
    }
    if deltas:
        primitive['targets'] = [
            {'POSITION': gltf.accessor(delta.astype('<f4'), 'VEC3', target=34962, bounds=True)}
            for delta in deltas.values()
        ]
        mesh['weights'] = [0] * len(deltas)
        mesh['extras'] = {'targetNames': list(deltas)}
    mesh_id = gltf.add('meshes', mesh)
    return gltf.add('nodes', {'name': surface, 'mesh': mesh_id, 'skin': 0, 'extras': {'surface': surface}})


def add_rig(gltf, rig, positions):
    """Write a single shared skeleton with inverse matrices for the baked T-pose."""
    names = {}
    for index, (name, parent, _) in enumerate(rig):
        local = positions[index] if parent is None else positions[index] - positions[names[parent]]
        names[name] = gltf.add('nodes', {'name': name, 'translation': local.tolist()})
        if parent is not None:
            gltf.json['nodes'][names[parent]].setdefault('children', []).append(names[name])
    inverse = np.repeat(np.eye(4, dtype='<f4')[None], len(rig), axis=0)
    inverse[:, :3, 3] = -positions
    joints = list(names.values())
    accessor = gltf.accessor(inverse.transpose(0, 2, 1), 'MAT4')
    gltf.add('skins', {'name': 'Groza humanoid', 'skeleton': names['hips'], 'joints': joints, 'inverseBindMatrices': accessor})
    return names['hips']


def convert(archive_path):
    """Read the supplied Groza PMX and retain its selected visible material groups."""
    gltf = BinaryGltf()
    with zipfile.ZipFile(archive_path) as archive:
        files = {filename(entry).replace('\\', '/'): entry for entry in archive.infolist() if not entry.is_dir()}
        models = [name for name in files if name.lower().endswith('.pmx') and 'groza' in name.lower()]
        if not models:
            raise ValueError('The archive contains no Groza PMX model.')
        model_name = max(models, key=lambda name: files[name].file_size)
        doc = parse(archive.read(files[model_name]))
        if any(index >= len(doc['materials']) for index in SURFACES):
            raise ValueError('The selected PMX does not have the expected Groza material slots.')
        visible = np.unique(np.concatenate([
            doc['faces'][doc['materials'][index]['start']:doc['materials'][index]['end']].ravel()
            for index in SURFACES
        ]))
        low, high = doc['xyz'][visible, 1].min(), doc['xyz'][visible, 1].max()
        scale = HEIGHT_METERS / (high - low)
        center = np.array([0, low, 0])
        source_points = (doc['xyz'] - center) * PMX_TO_GLTF * scale
        source_normals = doc['normals'] * PMX_TO_GLTF
        rig = rig_definition()
        source_bones = {bone['name']: bone for bone in doc['bones']}
        source_positions = (np.array([source_bones[label]['head'] for _, _, label in rig]) - center) * PMX_TO_GLTF * scale
        target_positions, rotations = t_pose(rig, source_positions)
        joints, weights = fold_weights(doc, source_mapping(doc['bones'], rig))
        points, normals = apply_bind_pose(source_points, source_normals, joints, weights, source_positions, target_positions, rotations)
        arrays = (points, normals, joints, weights, source_points, source_normals)
        source_note = {
            'archive': archive_path.name, 'model': model_name, 'author': 'Sunborn Network Technology',
            'rigging': 'DesmondChan', 'sourceSha256': hashlib.sha256(archive_path.read_bytes()).hexdigest(),
            'terms': doc['credits'],
        }
        gltf.json['asset']['copyright'] = 'Model by Sunborn Network Technology. PMX rigging and fixes by DesmondChan.'
        gltf.json['asset']['extras'] = {'source': source_note}
        root = add_rig(gltf, rig, target_positions)
        scene_nodes = [root]
        textures = {}
        for index, surface in SURFACES.items():
            material = doc['materials'][index]
            texture = material['texture']
            if texture < 0 or texture >= len(doc['textures']):
                raise ValueError(f'The {surface} material has no valid diffuse texture.')
            if texture not in textures:
                texture_name = doc['textures'][texture]
                original = texture_entry(archive, files, model_name, texture_name)
                textures[texture] = build_texture(gltf, original, PurePosixPath(texture_name.replace('\\', '/')).name, lossless=surface == 'Face')
            material_id = add_material(gltf, material, surface, textures[texture])
            scene_nodes.append(add_surface(gltf, doc, surface, material, material_id, arrays, scale))
    gltf.json['scenes'] = [{'name': 'Groza', 'nodes': scene_nodes}]
    return gltf, source_note, np.ptp(points[visible], axis=0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path, help='Original locally downloaded Groza.zip')
    parser.add_argument('--out', type=Path, default=ROOT / 'assets/local/groza-pack.js', help='Output sidecar JS')
    parser.add_argument('--glb', type=Path, default=ROOT / '.cache/mmd/groza.glb', help='Local GLB used for validation')
    args = parser.parse_args()
    gltf, source, dimensions = convert(args.archive)
    binary = gltf.encode()
    pack = {'id': 'groza-v1', 'name': 'Groza', 'data': base64.b64encode(binary).decode('ascii'), 'source': source}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    pending = args.out.with_suffix('.js.tmp')
    pending.write_text('globalThis.AniCharacterMmdPack=' + json.dumps(pack, separators=(',', ':'), ensure_ascii=False) + ';\n', encoding='utf-8')
    pending.replace(args.out)
    args.glb.parent.mkdir(parents=True, exist_ok=True)
    args.glb.write_bytes(binary)
    print(json.dumps({
        'sizeBytes': len(binary), 'worldSizeMeters': dimensions.astype(float).round(5).tolist(),
        'surfaces': [mesh['name'] for mesh in gltf.json['meshes']], 'jointCount': len(gltf.json['skins'][0]['joints']),
        'textureCount': len(gltf.json['textures']), 'sha256': hashlib.sha256(binary).hexdigest(),
    }, ensure_ascii=False))


if __name__ == '__main__':
    main()
