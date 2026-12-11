"""Build the compact editor GLB from the AmarilloArts source cage dump."""
import base64
import hashlib
import io
import json
import math
import struct
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / '.cache/amarillo'
ASSETS = ROOT / 'assets/amarillo'
source = json.loads((CACHE / 'source.json').read_text(encoding='utf-8'))
assert source['schema'] == 'amarillo-source-v1'
attachments = json.loads((CACHE / 'evaluated-attachments.json').read_text(encoding='utf-8'))
assert attachments['schema'] == 'amarillo-evaluated-attachments-v1'
source_sha = hashlib.sha256((ASSETS / 'BlenderChan - Free.blend').read_bytes()).hexdigest()
assert source_sha == 'f2e6cf2ccc7799bb614a0b6ef982a2b9bbd446884c358796d5ba5eba5f2c22ad'

source_info = {
    'model': 'Blender-Chan (Free)',
    'author': 'AmarilloArts',
    'license': 'CC0-1.0',
    'licenseUrl': 'https://creativecommons.org/publicdomain/zero/1.0/',
    'url': 'https://amarilloarts.itch.io/blender-chan',
    'terms': 'https://amarilloarts.itch.io/blender-chan',
    'sourceSha256': source_sha,
}
palette = {
    'skinColor': '#f2ccba', 'eyeColor': '#8d554b', 'hairColor': '#28313e',
    'hairAccent': '#495668', 'shirtColor': '#4a5662', 'jacketColor': '#394651',
}

gltf = {
    'asset': {'version': '2.0', 'generator': 'AniCharacter Amarillo preparation'},
    'extras': {'source': source_info},
    'scenes': [{'nodes': []}], 'scene': 0, 'nodes': [], 'skins': [], 'meshes': [],
    'materials': [], 'accessors': [], 'bufferViews': [], 'buffers': [],
    'extensionsUsed': ['KHR_materials_unlit'], 'textures': [], 'images': [], 'samplers': [],
}
blob = bytearray()


def append_view(data, target=None):
    index = len(gltf['bufferViews'])
    view = {'buffer': 0, 'byteOffset': len(blob), 'byteLength': len(data)}
    if target:
        view['target'] = target
    gltf['bufferViews'].append(view)
    blob.extend(data)
    blob.extend(b'\0' * (-len(blob) % 4))
    return index


def accessor(values, kind, component=5126, target=34962, bounds=False):
    types = {5123: '<u2', 5125: '<u4', 5126: '<f4'}
    values = np.array(values, dtype=types[component])
    if not np.all(np.isfinite(values)):
        raise ValueError('Nonfinite values in GLB accessor')
    item = {
        'bufferView': append_view(values.tobytes(), target),
        'type': kind, 'componentType': component, 'count': len(values),
    }
    if bounds:
        item['min'] = values.min(axis=0).tolist()
        item['max'] = values.max(axis=0).tolist()
    gltf['accessors'].append(item)
    return len(gltf['accessors']) - 1


def gltf_space(values):
    values = np.asarray(values)
    return values[..., [0, 2, 1]] * [1, 1, -1]


body_bones = source['rigs']['BlenderChan Rig_rig']['bones']
rig_names = []
parents = {}
rest = {}
joint_remap = {}


def joint(name, parent, bone):
    if name in rest:
        raise ValueError(f'Duplicate joint {name}')
    rig_names.append(name)
    parents[name] = parent
    rest[name] = gltf_space(bone['headWorld'])


def body_joint(name, parent, source_name, *aliases):
    joint(name, parent, body_bones[source_name])
    for alias in (source_name, *aliases):
        joint_remap[alias] = name


body_joint('hips', None, 'root.x', 'Butt_L', 'Butt_R')
body_joint('spine', 'hips', 'spine_01.x')
body_joint('chest', 'spine', 'spine_02.x', 'Boob_L', 'Boob_R')
body_joint('neck', 'chest', 'neck.x')
body_joint('head', 'neck', 'head.x')
for side, suffix in [('left', 'l'), ('right', 'r')]:
    def b(part, parent, source_part, *aliases):
        body_joint(side + part, parent, source_part + '.' + suffix, *(name + '.' + suffix for name in aliases))

    b('UpperLeg', 'hips', 'thigh', 'thigh_stretch', 'thigh_twist')
    b('LowerLeg', side + 'UpperLeg', 'leg', 'leg_stretch', 'leg_twist')
    b('Foot', side + 'LowerLeg', 'foot')
    b('Toes', side + 'Foot', 'toes_01')
    b('Shoulder', 'chest', 'shoulder')
    b('UpperArm', side + 'Shoulder', 'arm', 'arm_stretch', 'c_arm_twist_offset')
    b('LowerArm', side + 'UpperArm', 'forearm', 'forearm_stretch', 'forearm_twist')
    b('Hand', side + 'LowerArm', 'hand')
    for label, source_finger in [('Thumb', 'thumb'), ('Index', 'index'), ('Middle', 'middle'), ('Ring', 'ring'), ('Little', 'pinky')]:
        prefix = side + label
        aliases = () if source_finger == 'thumb' else ('c_' + source_finger + '1_base',)
        first, second = ('Metacarpal', 'Proximal') if label == 'Thumb' else ('Proximal', 'Intermediate')
        b(label + first, side + 'Hand', source_finger + '1', *aliases)
        b(label + second, prefix + first, 'c_' + source_finger + '2')
        b(label + 'Distal', prefix + second, 'c_' + source_finger + '3')
for side, source_eye in [('left', 'Bone_Eye_L'), ('right', 'Bone_Eye_R')]:
    joint(side + 'Eye', 'head', source['rigs']['Eyes_Rig']['bones'][source_eye])
    joint_remap[source_eye] = side + 'Eye'

hair_bones = source['rigs']['Hair Rig']['bones']
for name, bone in hair_bones.items():
    if not bone['deform']:
        continue
    parent = bone['parent']
    while parent is not None and not hair_bones[parent]['deform']:
        parent = hair_bones[parent]['parent']
    joint('Hair_' + name, 'Hair_' + parent if parent else 'head', bone)
    joint_remap[name] = 'Hair_' + name

# Raise the two A-pose chains using the source shoulder and elbow pivots.
# Bake the same weighted transforms into the vertex bases and morph deltas.
rotations = {name: np.eye(3) for name in rig_names}
origins = {name: pivot.copy() for name, pivot in rest.items()}
floor_shift = np.array([0, 0.04, 0])


def align(vector, target):
    vector = vector / np.linalg.norm(vector)
    axis = np.cross(vector, target)
    sin = np.linalg.norm(axis)
    cos = float(vector @ target)
    skew = np.array([[0, -axis[2], axis[1]], [axis[2], 0, -axis[0]], [-axis[1], axis[0], 0]])
    return np.eye(3) + skew + skew @ skew * ((1 - cos) / (sin * sin)) if sin > 1e-9 else np.eye(3)


for side, sign in [('left', 1), ('right', -1)]:
    upper = side + 'UpperArm'
    lower = side + 'LowerArm'
    hand = side + 'Hand'
    target = np.array([sign, 0., 0.])
    rotations[upper] = align(origins[lower] - origins[upper], target)
    rotations[lower] = align(origins[hand] - origins[lower], target)
    rest[lower] = rest[upper] + rotations[upper] @ (origins[lower] - origins[upper])
    rest[hand] = rest[lower] + rotations[lower] @ (origins[hand] - origins[lower])
    for name in rig_names:
        if name == hand or name.startswith(tuple(side + f for f in ['Index', 'Thumb', 'Middle', 'Ring', 'Little'])):
            rotations[name] = rotations[lower]
            rest[name] = rest[hand] + rotations[lower] @ (origins[name] - origins[hand])

joint_ids = dict(zip(rig_names, range(len(rig_names))))
for name in rig_names:
    parent = parents[name]
    translation = rest[name] - rest[parent] if parent else rest[name] + floor_shift
    gltf['nodes'].append({'name': name, 'translation': translation.tolist()})
for name, parent in parents.items():
    index = joint_ids[name]
    if parent is not None:
        gltf['nodes'][joint_ids[parent]].setdefault('children', []).append(index)
    else:
        gltf['scenes'][0]['nodes'].append(index)

inverse_binds = []
for name in rig_names:
    inverse = np.eye(4)
    inverse[:3, 3] = -(rest[name] + floor_shift)
    inverse_binds.append(inverse.T.ravel())
gltf['skins'].append({
    'name': 'Amarillo humanoid',
    'joints': list(joint_ids.values()),
    'skeleton': joint_ids['hips'],
    'inverseBindMatrices': accessor(inverse_binds, 'MAT4', target=None),
})


def world_space(vertices, matrix):
    matrix = np.asarray(matrix)
    return gltf_space(np.asarray(vertices) @ matrix[:3, :3].T + matrix[:3, 3])


def vertex_mapping(obj, fallback):
    indices = []
    weights = []
    for vertex in obj['weights']:
        merged = {}
        for index, weight in vertex:
            name = joint_remap.get(obj['vertexGroups'][index])
            if name and weight > 0:
                merged[name] = merged.get(name, 0) + weight
        entries = sorted(merged.items(), key=lambda item: -item[1])[:4] or [(fallback, 1)]
        total = sum(weight for _, weight in entries)
        ids = [joint_ids[name] for name, _ in entries]
        normalized = [weight / total for _, weight in entries]
        indices.append(ids + [0] * (4 - len(ids)))
        weights.append(normalized + [0] * (4 - len(ids)))
    return np.asarray(indices), np.asarray(weights)


rotation_array = np.array([rotations[name] for name in rig_names])
rest_array = np.array([rest[name] for name in rig_names])
origin_array = np.array([origins[name] for name in rig_names])


def skin_rest(points, ids, weights, deltas=False):
    values = np.broadcast_to(points[:, None, :], (len(points), 4, 3))
    if not deltas:
        values = values - origin_array[ids]
    mapped = np.einsum('...ij,...j->...i', rotation_array[ids], values)
    if not deltas:
        mapped += rest_array[ids]
    return (mapped * weights[..., None]).sum(axis=1) + (0 if deltas else floor_shift)


def linear(hexcode):
    rgb = np.array([int(hexcode[k:k + 2], 16) / 255 for k in (1, 3, 5)])
    return np.where(rgb <= .04045, rgb / 12.92, ((rgb + .055) / 1.055) ** 2.4).tolist()


def iris_texture():
    size = 128
    x, y = np.meshgrid((np.arange(size) + .5) / size * 2 - 1, (np.arange(size) + .5) / size * 2 - 1)
    radius = np.hypot(x, y)
    angle = np.arctan2(y, x)
    modulation = (1.05 + y * .25 + np.cos(angle * 32 + radius * 7) * .07)[..., None]
    rgb = np.clip(np.array([141, 85, 75]) * modulation, 0, 255)
    rgb = np.where(((radius < .26) | (radius > .88))[..., None], [28, 23, 29], rgb)
    rgb = np.where((np.hypot(x + .26, y + .3) < .09)[..., None], [248, 239, 229], rgb)
    image = Image.fromarray(np.uint8(rgb), 'RGB')
    buffer = io.BytesIO()
    image.save(buffer, format='PNG')
    gltf['images'].append({'bufferView': append_view(buffer.getvalue()), 'mimeType': 'image/png'})
    gltf['samplers'].append({'wrapS': 33071, 'wrapT': 33071})
    gltf['textures'].append({'source': 0, 'sampler': 0})
    return {'index': 0}


iris_map = iris_texture()
colors = {
    'Iris': '#ffffff', 'Sclera': '#f9f2ee', 'Brows': '#30303b', 'Lashes': '#302b33',
    'Teeth': '#f1e3dd', 'Mouth': '#8e4d55', 'Hair': palette['hairColor'],
    'HairAccent': palette['hairAccent'], 'Face': '#ffffff', 'Skin': '#ffffff',
    'Top': palette['shirtColor'], 'Skirt': palette['jacketColor'],
    'Pants': '#544e5c', 'Shoes': '#343a44', 'Sole': '#282d38', 'Gloves': '#343a44',
}
material_ids = {}


def material(name):
    if name in material_ids:
        return material_ids[name]
    pbr = {'baseColorFactor': linear(colors[name]) + [1], 'metallicFactor': 0, 'roughnessFactor': .75}
    if name == 'Iris':
        pbr['baseColorTexture'] = iris_map
    entry = {'name': name, 'pbrMetallicRoughness': pbr, 'doubleSided': name in {'Hair', 'HairAccent', 'Brows', 'Lashes', 'Skirt'}}
    if name in {'Iris', 'Sclera', 'Brows', 'Lashes'}:
        entry['extensions'] = {'KHR_materials_unlit': {}}
    gltf['materials'].append(entry)
    material_ids[name] = len(gltf['materials']) - 1
    return material_ids[name]


def triangles(obj):
    for polygon in obj['polygons']:
        start = polygon['loopStart']
        for i in range(1, polygon['loopTotal'] - 1):
            yield polygon['materialIndex'], [start, start + i, start + i + 1]


def normals(points, faces):
    corners = points[faces]
    cross = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
    values = np.zeros_like(points)
    for corner in range(3):
        np.add.at(values, faces[:, corner], cross)
    lengths = np.linalg.norm(values, axis=1, keepdims=True)
    return np.divide(values, lengths, out=np.tile([0., 1., 0.], (len(values), 1)), where=lengths > 1e-10)


expressions = {
    'blink': ['EyeTopL Closed', 'EyeTopR Closed'],
    'blinkLeft': ['EyeTopL Closed'], 'blinkRight': ['EyeTopR Closed'],
    'happy': ['MouthClosed Happy'], 'joy': ['MouthClosed Happy+'],
    'aa': ['MouthOpen Smile'], 'mouthClosed': ['MouthClosed'],
}
identities = ['jawTaper', 'eyeScale', 'browTilt', 'pupilSize']


def smooth(low, high, values):
    values = np.clip((values - low) / (high - low), 0., 1.)
    return values ** 2 * (3 - 2 * values)


def identity(surface, name, world):
    dx = np.zeros_like(world)
    x, y, z = world.T
    side = np.sign(x)
    if name == 'jawTaper' and surface == 'Face':
        falloff = smooth(1.47, 1.53, y) * (1 - smooth(1.55, 1.6, y)) * smooth(.01, .075, z)
        dx[:, 0] = -x * .18 * falloff
    if name == 'eyeScale' and surface in {'Sclera', 'Iris', 'Face', 'Lashes'}:
        cx = 0.043 * side
        cy = 1.604
        falloff = 1 - smooth(.008, .048, np.hypot(x - cx, y - cy))
        if surface == 'Face':
            falloff *= smooth(.022, .072, z)
        dx[:, 0] = (x - cx) * .14 * falloff
        dx[:, 1] = (y - cy) * .19 * falloff
    if name == 'browTilt' and surface == 'Brows':
        dx[:, 1] = (x - .053 * side) * .23 * side
    if name == 'pupilSize' and surface == 'Iris':
        dx[:, 0] = (x - .049 * side) * .21
        dx[:, 1] = (y - 1.607) * .21
        dx[:, 2] = .001
    return dx


def surface_for(obj_name, material_name, height):
    if obj_name == 'Body Top':
        return 'Face' if height > 1.459 else 'Skin'
    if obj_name == 'Eyes_Rigged':
        return {'Eye_Retina': 'Sclera', 'Eye_Iris': 'Iris', 'Eye_Cornea': None}[material_name]
    if obj_name == 'Mouth_GameReady':
        return 'Teeth' if material_name == 'Teeth' else 'Mouth'
    if obj_name == 'Boots_ThighHighs':
        return 'Sole' if material_name == 'Boot_Sole' else 'Shoes'
    return {
        'Hair Bun': 'HairAccent', 'Skirt': 'Skirt',
    }.get(obj_name, source['surfaceHints'][obj_name]['surface'])


def capture_object(obj_name, obj):
    shapes = obj['shapes']
    basis = np.array(obj['vertices'])
    if 'Basis' in shapes:
        basis = np.array(shapes['Basis']['positions'])
    neutral = basis.copy()
    for name, shape in shapes.items():
        if name == 'Basis' or not shape['value'] or any(name in keys for keys in expressions.values()):
            continue
        relative = shapes.get(shape['relativeKey'], {}).get('positions', basis)
        neutral += (np.array(shape['positions']) - relative) * shape['value']
    world = world_space(neutral, obj['matrixWorld'])
    if obj_name == 'Body Top':
        evaluated = attachments['objects'][obj_name]
        head = gltf_space(evaluated['displayWorldVertices'])
        weight = smooth(1.405, 1.473, world[:, 1])[:, None]
        world = world * (1 - weight) + head * weight
    ids, weights = vertex_mapping(obj, 'head' if source['surfaceHints'][obj_name]['partSlot'] in {'head', 'hair'} else 'hips')
    posed = skin_rest(world, ids, weights)
    loops = np.asarray(obj['loops'])
    uvs = next(iter(obj['uvLayers'].values()), [[0, 0]] * len(loops))
    source_colors = obj['colors'].get('Color')
    groups = {}
    faces = []
    for slot, loop_ids in triangles(obj):
        vertex = loops[loop_ids]
        surface = surface_for(obj_name, obj['materials'][slot] if obj['materials'] else None, world[vertex, 1].mean())
        if surface is not None:
            groups.setdefault(surface, []).append(loop_ids)
            faces.append(vertex)
    vertex_normals = normals(posed, np.asarray(faces))
    delta_by_expression = {}
    linear = np.array(obj['matrixWorld'])[:3, :3]
    for name, keys in expressions.items():
        delta = np.zeros_like(basis)
        for key in keys:
            if key in shapes:
                shape = shapes[key]
                delta += np.array(shape['positions']) - shapes.get(shape['relativeKey'], {}).get('positions', basis)
        if np.any(np.abs(delta) > .000001):
            delta_by_expression[name] = skin_rest(gltf_space(delta @ linear.T), ids, weights, deltas=True)
    if 'blink' in delta_by_expression and obj_name in {'Body Top', 'Eyelashes'}:
        posed += delta_by_expression['blink'] * 0.11
        for name in ('blink', 'blinkLeft', 'blinkRight'):
            if name in delta_by_expression:
                delta_by_expression[name] *= 0.89
        vertex_normals = normals(posed, np.asarray(faces))
    for surface, surface_faces in groups.items():
        remap = {}
        indexed = []
        vertices = []
        texcoords = []
        vertex_colors = []
        use_color = surface in {'Face', 'Skin'} and source_colors
        for loop in np.asarray(surface_faces).ravel():
            vertex = loops[loop]
            uv = tuple(uvs[loop])
            color = tuple(source_colors['linear'][loop if source_colors['domain'] == 'CORNER' else vertex]) if use_color else ()
            key = (int(vertex), uv, color)
            if key not in remap:
                remap[key] = len(vertices)
                vertices.append(vertex)
                texcoords.append((uv[0], 1 - uv[1]))
                if use_color:
                    rgb = np.asarray(color[:3])
                    warm = np.minimum(rgb * [1.035, .9, .79], 1)
                    color = (*warm.tolist(), color[3])
                vertex_colors.append(color)
            indexed.append(remap[key])
        mesh_positions = posed[vertices]
        if obj_name == 'Tights':
            mesh_positions = mesh_positions + vertex_normals[vertices] * 0.0015
        attributes = {
            'POSITION': accessor(mesh_positions, 'VEC3', bounds=True),
            'NORMAL': accessor(vertex_normals[vertices], 'VEC3'),
            'TEXCOORD_0': accessor(texcoords, 'VEC2'),
            'JOINTS_0': accessor(ids[vertices], 'VEC4', 5123),
            'WEIGHTS_0': accessor(weights[vertices], 'VEC4'),
        }
        if use_color:
            attributes['COLOR_0'] = accessor(np.clip(vertex_colors, 0, 1), 'VEC4')
        primitive = {'attributes': attributes, 'material': material(surface), 'indices': accessor(indexed, 'SCALAR', 5123, target=34963)}
        mesh = {'name': surface, 'primitives': [primitive]}
        targets = {name: delta[vertices] for name, delta in delta_by_expression.items() if np.any(np.abs(delta[vertices]) > .000001)}
        for name in identities:
            delta = identity(surface, name, mesh_positions)
            if np.any(delta):
                targets[name] = delta
        if targets:
            mesh['extras'] = {'targetNames': list(targets)}
            primitive['targets'] = [{'POSITION': accessor(delta, 'VEC3', bounds=True)} for delta in targets.values()]
        part = ('head' if surface == 'Face' else source['surfaceHints'][obj_name]['partSlot'])
        node = {'name': surface, 'mesh': len(gltf['meshes']), 'skin': 0, 'extras': {'surface': surface, 'partSlot': part}}
        gltf['meshes'].append(mesh)
        gltf['scenes'][0]['nodes'].append(len(gltf['nodes']))
        gltf['nodes'].append(node)


for name, obj in source['objects'].items():
    cage = obj['evaluatedMirrorCage']
    evaluated = {**obj, **cage}
    if len(cage['vertices']) != len(obj['vertices']):
        evaluated['shapes'] = {'Basis': {'positions': cage['vertices'], 'value': 0}}
        for key, positions in cage['shapePositions'].items():
            evaluated['shapes'][key] = {'positions': positions, 'value': obj['shapes'][key]['value'], 'relativeKey': 'Basis'}
    attachment = attachments['objects'].get(name)
    if attachment and name != 'Body Top':
        evaluated.update(attachment)
        vertices = np.asarray(attachment['displayWorldVertices'])
        evaluated['vertices'] = vertices
        evaluated['matrixWorld'] = np.eye(4)
        evaluated['shapes'] = {'Basis': {'positions': vertices, 'value': 0}}
        if name == 'Eyelashes':
            rest_lashes = world_space(obj['vertices'], obj['matrixWorld'])
            display_lashes = gltf_space(vertices)
            distances = np.linalg.norm(display_lashes[:, None, :] - rest_lashes[None, :, :], axis=2)
            indices = np.argmin(distances, axis=1)
            for key in expressions['blink']:
                raw = np.asarray(obj['shapes'][key]['positions']) - np.asarray(obj['shapes']['Basis']['positions'])
                delta = raw @ np.asarray(obj['matrixWorld'])[:3, :3].T
                evaluated['shapes'][key] = {'positions': vertices + delta[indices], 'value': 0, 'relativeKey': 'Basis'}
    capture_object(name, evaluated)

gltf['buffers'].append({'byteLength': len(blob)})
json_bytes = json.dumps(gltf, separators=(',', ':')).encode()
json_bytes += b' ' * (-len(json_bytes) % 4)
glb = struct.pack('<4sII', b'glTF', 2, 28 + len(json_bytes) + len(blob))
glb += struct.pack('<I4s', len(json_bytes), b'JSON') + json_bytes
glb += struct.pack('<I4s', len(blob), b'BIN\0') + blob
(CACHE / 'base.glb').write_bytes(glb)
pack = {
    'id': 'amarillo-v1', 'name': 'Amarillo base', 'palette': palette, 'source': source_info,
    'data': base64.b64encode(glb).decode(),
}
(ASSETS / 'base-pack.js').write_text('globalThis.AniCharacterAmarilloPack = ' + json.dumps(pack, separators=(',', ':')) + ';\n', encoding='utf-8')
print(f'Wrote {len(glb):,} bytes, {len(gltf["meshes"])} skinned meshes, {len(rig_names)} joints')

