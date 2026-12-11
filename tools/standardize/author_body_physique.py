"""Cook editable physique shapes and a local AniCharacter morph pack from the fitted rest skin."""
import argparse
import base64
from dataclasses import dataclass
import hashlib
import heapq
import json
import math
from pathlib import Path
import subprocess
import sys
import zlib

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from attach_head import world_transforms
from face_glb import Glb
from fit_physique import ease, section_curve
from normalize_models import skin_matrices


# Cross sections from the upper thighs to the shoulder girdle. Each target
# controls the lateral radius and the two sides of the profile independently.
LEVELS = (-.40, -.23, -.07, .12, .31, .48, .65, .81, .93)
TORSO = {
    'lean': ((1, 1, 1), (.97, .96, .94), (.92, .91, .90), (.87, .84, .89),
             (.87, .82, .88), (.91, .89, .90), (.94, .96, .93), (.97, .99, .96), (1, 1, 1)),
    'fuller': ((1, 1, 1), (1.04, 1.08, 1.11), (1.11, 1.14, 1.18), (1.16, 1.24, 1.21),
               (1.17, 1.30, 1.20), (1.13, 1.21, 1.15), (1.09, 1.11, 1.11), (1.05, 1.04, 1.06), (1, 1, 1)),
    'soft': ((1, 1, 1), (1, 1, 1), (1.01, 1.02, 1.02), (1.02, 1.05, 1.02),
             (1.02, 1.06, 1.02), (.99, 1.03, 1.00), (.98, .99, .97), (.97, .99, .98), (1, 1, 1)),
    'athletic': ((1, 1, 1), (1.02, 1.01, 1.04), (1.02, 1.00, 1.06), (1.00, .97, 1.03),
                 (.99, .95, 1.01), (1.01, .99, 1.05), (1.04, 1.01, 1.12), (1.035, 1.02, 1.12), (1, 1, 1)),
}
LABELS = {
    'lean': 'Build - Lean', 'fuller': 'Build - Fuller', 'soft': 'Muscularity - Soft',
    'athletic': 'Muscularity - Athletic', 'shoulderCorrection': 'Corrective - Broad shoulder',
    'hipCorrection': 'Corrective - Full hip and thigh',
}


@dataclass
class Body:
    path: Path
    id: str
    node: int
    points: np.ndarray
    normals: np.ndarray
    triangles: np.ndarray
    joints: dict


def read_body(path):
    g = Glb(path)
    info = g.doc['asset']['extras']['aniBody']
    nodes = g.doc['nodes']
    node_id = next(i for i, n in enumerate(nodes) if n.get('name') == info['meshNode'] and 'mesh' in n)
    node = nodes[node_id]
    primitive, = g.doc['meshes'][node['mesh']]['primitives']
    world = world_transforms(nodes)
    if not np.allclose(world[node_id], np.eye(4), atol=1e-5) or not np.allclose(
            skin_matrices(g, world, node['skin']), np.eye(4), atol=1e-5):
        raise ValueError(f'{path.name} must have its studio-frame geometry at the skin rest pose')
    joints = {n['extras']['humanoidBone']: world[i][:3, 3] for i, n in enumerate(nodes)
              if 'humanoidBone' in n.get('extras', {})}
    attributes = primitive['attributes']
    return Body(path, info['physique']['id'], node_id, g.read(attributes['POSITION']).astype(float),
                g.read(attributes['NORMAL']).astype(float), g.read(primitive['indices']).reshape(-1, 3), joints)


def band(v, a, b, c, d):
    return ease(a, b, v) * (1 - ease(c, d, v))


def edges_of(triangles):
    return np.unique(np.sort(np.concatenate([triangles[:, [0, 1]], triangles[:, [1, 2]], triangles[:, [2, 0]]]), axis=1), axis=0)


def slice_profile(body, heights):
    a, b = body.points[edges_of(body.triangles)].transpose(1, 0, 2)
    shapes = []
    for y in heights:
        crossing = (a[:, 1] >= y) != (b[:, 1] >= y)
        lo, hi = a[crossing], b[crossing]
        p = lo + (hi - lo) * ((y - lo[:, 1]) / (hi[:, 1] - lo[:, 1]))[:, None]
        p = p[np.abs(p[:, 0]) < .228]
        low, high = p[:, 2].min(), p[:, 2].max()
        center = (low + high) * .5
        shapes.append((y, np.abs(p[:, 0]).max(), high - center, center - low, center))
    return np.asarray(shapes)


def torso_guides(body, sculta, out):
    """Model the endpoint contours with Sculta lofts and read their section dimensions back in glTF space."""
    hip = body.joints['leftUpperLeg'][1]
    neck = body.joints['neck'][1]
    neutral = slice_profile(body, hip + np.asarray(LEVELS) * (neck - hip))
    files = ['units("m")']
    parts = {'neutral': np.ones((len(neutral), 3)), **TORSO}
    for name, scales in parts.items():
        rings = []
        for (y, width, front, back, center), (sx, sf, sb) in zip(neutral, scales):
            points = []
            for i in range(32):
                angle = math.tau * i / 32
                side, direction = math.cos(angle), math.sin(angle)
                z = center + direction * (front * sf if direction >= 0 else back * sb)
                points.append(f'({width * sx * side:.8f},{-z:.8f})')
            rings.append(f'({y:.8f},[{",".join(points)}])')
        files.append(f'{name} = loft([{",".join(rings)}],segs=32)')
    program = out / 'Body physique guides.sculta'
    result = out / 'Body physique guides.glb'
    program.write_text('\n'.join(files) + '\n', encoding='utf-8')
    subprocess.run(['node', str(sculta), 'eval', '--strict', '--scene', '--out', str(result), str(program)], check=True)
    g = Glb(result)
    contours = {}
    for node in g.doc['nodes']:
        name = node.get('name')
        if name not in parts:
            continue
        primitive, = g.doc['meshes'][node['mesh']]['primitives']
        p = g.read(primitive['attributes']['POSITION'])
        widths = []
        for y, _, _, _, center in neutral:
            ring = p[np.abs(p[:, 1] - y) < .00002]
            widths.append([np.abs(ring[:, 0]).max(), ring[:, 2].max() - center, center - ring[:, 2].min()])
        contours[name] = np.asarray(widths)
    original = contours.pop('neutral')
    return {name: np.column_stack((neutral[:, 0], values / original - 1, neutral[:, -1])) for name, values in contours.items()}


def region_masks(points, joints):
    x, y, _ = points.T
    shoulder = joints['leftUpperArm']
    hip = joints['leftUpperLeg']
    arm = ease(shoulder[0] - .012, shoulder[0] + .101, np.abs(x)) * ease(shoulder[1] - .16, shoulder[1] - .065, y)
    leg = 1 - ease(hip[1] - .20, hip[1] - .025, y)
    return arm, leg


def extremity_guard(p, j):
    x, y, _ = p.T
    collar = 1 - ease(j['neck'][1] - .10, j['neck'][1] - .055, y) * (1 - ease(.059, .132, abs(x)))
    soles = ease(j['leftFoot'][1] + .027, j['leftFoot'][1] + .078, y)
    wrist = 1 - ease(j['leftHand'][0] - .083, j['leftHand'][0] - .031, abs(x))
    return collar * soles * wrist


def sculpt(body, guides):
    p, j = body.points, body.joints
    x, y, z = p.T
    lateral = np.abs(x)
    side = np.sign(x)
    arm_mask, leg_mask = region_masks(p, j)
    shoulder, elbow, wrist = (j[k] for k in ('leftUpperArm', 'leftLowerArm', 'leftHand'))
    hip, knee, ankle = (j[k] for k in ('leftUpperLeg', 'leftLowerLeg', 'leftFoot'))
    arm_x = [shoulder[0], elbow[0], wrist[0]]
    arm_t = (lateral - shoulder[0]) / (wrist[0] - shoulder[0])
    arm_y = y - np.interp(lateral, arm_x, [shoulder[1], elbow[1], wrist[1]])
    arm_z = z - np.interp(lateral, arm_x, [shoulder[2], elbow[2], wrist[2]])
    leg_y = [ankle[1], knee[1], hip[1]]
    leg_t = (y - ankle[1]) / (hip[1] - ankle[1])
    leg_x = x - side * np.interp(y, leg_y, [ankle[0], knee[0], hip[0]])
    leg_z = z - np.interp(y, leg_y, [ankle[2], knee[2], hip[2]])
    deltoid = band(arm_t, -.08, .10, .21, .39)
    athletic_deltoid = band(arm_t, -.01, .18, .24, .40)
    upper_arm = band(arm_t, .12, .26, .35, .49)
    forearm = band(arm_t, .45, .58, .69, .93)
    thigh = band(leg_t, .52, .66, .81, 1.06)
    calf = band(leg_t, .04, .19, .31, .51)
    front_arm = ease(-.016, .024, arm_z)
    front_leg = ease(-.020, .035, leg_z)
    top_arm = ease(-.014, .040, arm_y)
    arm_fold = ease(shoulder[0] - .050, shoulder[0] + .010, lateral)
    arm_fold *= band(y - shoulder[1], -.125, -.072, -.017, .040)
    zero = np.zeros(len(p))
    results = {}
    for name, guide in guides.items():
        width, front, back, center = section_curve(y, guide)
        if name == 'athletic':
            # Leave room for the upper arm to fold down against the chest.
            width = width * (1 - .82 * arm_fold)
        depth = z - center
        torso = np.column_stack((x * width, zero, depth * np.where(depth > 0, front, back)))
        if name == 'lean':
            arm = np.column_stack((zero, arm_y * (-.10 * deltoid - .16 * upper_arm - .09 * forearm),
                                  arm_z * (-.10 * deltoid - .17 * upper_arm - .10 * forearm)))
            leg = np.column_stack((leg_x * (-.15 * thigh - .09 * calf), zero,
                                  leg_z * (-.17 * thigh - .10 * calf)))
        elif name == 'fuller':
            arm = np.column_stack((zero, arm_y * (.12 * deltoid + .18 * upper_arm + .10 * forearm),
                                  arm_z * (.11 * deltoid + .14 * upper_arm + .08 * forearm)))
            leg = np.column_stack((leg_x * (.20 * thigh + .11 * calf), zero,
                                  leg_z * (.19 * thigh + .09 * calf)))
        elif name == 'soft':
            arm = np.column_stack((zero, arm_y * (-.07 * deltoid - .07 * upper_arm),
                                  arm_z * (-.05 * deltoid - .08 * upper_arm - .045 * forearm)))
            leg = np.column_stack((leg_x * (-.055 * thigh - .06 * calf), zero,
                                  leg_z * (-.07 * thigh - .10 * calf * (1 - front_leg))))
        else:
            arm = np.column_stack((zero, arm_y * (.22 * athletic_deltoid * top_arm + .11 * upper_arm + .16 * forearm * top_arm),
                                  arm_z * (.12 * deltoid + upper_arm * (.15 + .13 * front_arm) + .13 * forearm)))
            leg = np.column_stack((leg_x * (.13 * thigh + .14 * calf), zero,
                                  leg_z * (thigh * (.13 + .13 * front_leg) + .24 * calf * (1 - front_leg))))
        trunk_mask = 1 - arm_mask - leg_mask
        results[name] = torso * trunk_mask[:, None] + arm * arm_mask[:, None] + leg * leg_mask[:, None]

    axilla = band(lateral, .058, .108, .163, .301) * band(y - shoulder[1], -.16, -.092, -.022, .045)
    outer_hip = band(lateral, .046, .096, .146, .224) * band(y - hip[1], -.19, -.11, -.012, .095)
    results['shoulderCorrection'] = np.column_stack((side * .006 * axilla, -.008 * axilla, zero))
    results['hipCorrection'] = np.column_stack((side * .010 * outer_hip, -.004 * outer_hip, zero))
    return results


def relax(body, targets, iterations):
    """Fair the displacement across welded neighbors and pin the authored joins and extremities."""
    _, representative, remap = np.unique(np.round(body.points, 6), axis=0, return_index=True, return_inverse=True)
    edges = edges_of(remap[body.triangles])
    ends = np.concatenate((edges, edges[:, ::-1]))
    degree = np.maximum(1, np.bincount(ends[:, 0], minlength=len(representative)))
    total = np.bincount(remap)
    guard = extremity_guard(body.points[representative], body.joints)[:, None]
    result = {}
    for name, target in targets.items():
        values = np.zeros((len(total), target.shape[1]))
        np.add.at(values, remap, target)
        values /= total[:, None]
        for _ in range(iterations):
            average = np.zeros_like(values)
            np.add.at(average, ends[:, 0], values[ends[:, 1]])
            values = .65 * values + .35 * average / degree[:, None]
        values *= guard
        if name == 'fallback':
            values[:, 0] = limit_fallback_gradient(body.points[representative], edges, values[:, 0])
        result[name] = values[remap]
    return result


def limit_fallback_gradient(points, edges, values):
    """Fade from the sculpt to the cage over surface distance, including along short edges."""
    neighbors = [[] for _ in points]
    rates = np.linalg.norm(points[edges[:, 0]] - points[edges[:, 1]], axis=1) / .10
    for (a, b), rate in zip(edges, rates):
        neighbors[a].append((b, rate))
        neighbors[b].append((a, rate))
    weights = values.copy()
    pending = [(amount, i) for i, amount in enumerate(weights)]
    heapq.heapify(pending)
    while pending:
        start, a = heapq.heappop(pending)
        if start != weights[a]:
            continue
        for b, rate in neighbors[a]:
            limit = start + rate
            if limit < weights[b]:
                weights[b] = limit
                heapq.heappush(pending, (limit, b))
    return weights


def region_weights(points, joints):
    arm, leg = region_masks(points, joints)
    left = points[:, 0] >= 0
    return np.column_stack((1 - arm - leg, arm * left, arm * ~left, leg * left, leg * ~left))


def transfer(source, target, shapes):
    """Transfer displacement within the matching limb or torso surface, fading out unreliable matches."""
    p = source.points
    donor_weights = region_weights(p[source.triangles].mean(axis=1), source.joints)
    target_zones = region_weights(target.points, target.joints).argmax(axis=1)
    hits, faces, confidence = np.zeros_like(target.points), np.zeros((len(target.points), 3), dtype=int), np.zeros(len(target.points))
    source_points = p.tolist()
    for zone in range(donor_weights.shape[1]):
        region = source.triangles[donor_weights[:, zone] > .16]
        tree = BVHTree.FromPolygons(source_points, region.tolist(), all_triangles=True)
        for i in np.flatnonzero(target_zones == zone):
            hit, normal, triangle, distance = tree.find_nearest(Vector(target.points[i]), .055)
            if hit is None:
                continue
            agreement = normal.dot(Vector(target.normals[i]))
            if agreement < .3:
                continue
            hits[i], faces[i] = hit, region[triangle]
            confidence[i] = (1 - ease(.026, .055, distance)) * ease(.30, .70, agreement)
    matched = confidence > 0
    a, b, c = p[faces[matched]].transpose(1, 0, 2)
    u, v, w = b - a, c - a, hits[matched] - a
    def dot(a, b):
        return np.einsum('ij,ij->i', a, b)

    uu, uv, vv = dot(u, u), dot(u, v), dot(v, v)
    det = np.maximum(uu * vv - uv**2, 1e-20)
    beta = (vv * dot(w, u) - uv * dot(w, v)) / det
    gamma = (uu * dot(w, v) - uv * dot(w, u)) / det
    weights = np.column_stack((1 - beta - gamma, beta, gamma)).clip(0, 1)
    weights /= weights.sum(axis=1)[:, None]
    out = {}
    for name, shape in shapes.items():
        delta = np.zeros_like(target.points)
        delta[matched] = np.sum(shape[faces[matched]] * weights[:, :, None], axis=1) * confidence[matched, None]
        out[name] = delta
    print(f'{target.path.name}: {matched.sum()}/{len(matched)} vertices matched the source surface')
    out['fallback'] = (1 - confidence)[:, None]
    relaxed = relax(target, out, 5)
    fallback = relaxed.pop('fallback')[:, 0]
    return relaxed, fallback


def deflated(array):
    stream = zlib.compressobj(level=9, wbits=-15)
    data = stream.compress(array.tobytes()) + stream.flush()
    return base64.b64encode(data).decode('ascii')


def packed(body, shapes, fallback=None):
    targets = {}
    for name, delta in shapes.items():
        step = np.rint(delta * 100000)
        if not np.isfinite(step).all() or np.abs(step).max() > 32767:
            raise ValueError(f'Invalid displacement in {body.id} / {name}')
        targets[name] = deflated(step.astype('<i2'))
    profile = {'sha256': hashlib.sha256(body.path.read_bytes()).hexdigest(), 'node': body.node,
               'primitive': 0, 'count': len(body.points), 'targets': targets}
    if fallback is not None:
        profile['fallback'] = deflated(np.rint(fallback * 255).astype('u1'))
    return profile


def save_sculpts(body, shapes, path):
    """Keep skinning and UVs on the same base, with editable Blender shape keys at zero by default."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(body.path.resolve()), merge_vertices=True)
    bpy.context.view_layer.update()
    mesh = bpy.data.objects['StudioBody']
    def evaluated_positions():
        bpy.context.view_layer.update()
        posed = mesh.evaluated_get(bpy.context.evaluated_depsgraph_get())
        return np.asarray([tuple(posed.matrix_world @ vertex.co) for vertex in posed.data.vertices])

    neutral = evaluated_positions()
    coordinates = neutral[:, [0, 2, 1]] * [1, 1, -1]
    tree = KDTree(len(body.points))
    for i, p in enumerate(body.points):
        tree.insert(Vector(p), i)
    tree.balance()
    matches = [tree.find(Vector(p)) for p in coordinates]
    distance = max(match[2] for match in matches)
    if distance > .00002:
        raise ValueError(f'Blender vertices differ from the source sculpt by up to {distance * 1000:.3f} mm')
    correspondence = [match[1] for match in matches]
    base = mesh.shape_key_add(name='Basis')
    original = np.asarray([tuple(vertex.co) for vertex in base.data])
    # Blender imported the GLB with a posed armature. Sample the inverse of the
    # displayed skin per vertex so its editable key matches the browser delta.
    probe = mesh.shape_key_add(name='Skin mapping sample')
    probe.value = 1
    axes = []
    for direction in np.eye(3):
        probe.data.foreach_set('co', (original + direction * .05).astype('f').ravel())
        mesh.data.update()
        axes.append((evaluated_positions() - neutral) / .05)
    mesh.shape_key_remove(probe)
    to_world = np.stack(axes, axis=2)
    for name, label in LABELS.items():
        delta = shapes[name][correspondence][:, [0, 2, 1]] * [1, -1, 1]
        local = np.linalg.solve(to_world, delta[:, :, None])[..., 0]
        key = mesh.shape_key_add(name=label)
        key.data.foreach_set('co', (original + local).astype('f').ravel())
        key.value = 1
        mesh.data.update()
        error = np.linalg.norm(evaluated_positions() - neutral - delta, axis=1).max()
        if error > .00002:
            raise ValueError(f'{label} differed from the browser shape by {error * 1000:.3f} mm')
        key.value = 0
    mesh.active_shape_key_index = 0
    for obj in bpy.context.selected_objects:
        obj.select_set(False)
    mesh.select_set(True)
    bpy.context.view_layer.objects.active = mesh
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(path.resolve()))


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--sculta', type=Path, required=True, help='Path to Sculta’s npm CLI script')
    cli.add_argument('--library', type=Path, default=Path('assets/local/standardized'))
    cli.add_argument('--guides', type=Path, default=Path('.cache/standardize/physique'))
    cli.add_argument('--blend', type=Path, default=Path('output/Fixed body physique.blend'))
    args = cli.parse_args(sys.argv[sys.argv.index('--') + 1:])
    args.guides.mkdir(parents=True, exist_ok=True)
    body = read_body(args.library / 'Fixed body.glb')
    primary = relax(body, sculpt(body, torso_guides(body, args.sculta, args.guides)), 3)
    recipient = read_body(args.library / 'Groza base.glb')
    secondary, fallback = transfer(body, recipient, primary)
    save_sculpts(body, primary, args.blend)
    profiles = {body.id: packed(body, primary), recipient.id: packed(recipient, secondary, fallback)}
    (args.library / 'Body physique profiles.json').write_text(json.dumps(profiles, separators=(',', ':')), encoding='utf-8')


if __name__ == '__main__':
    main()
