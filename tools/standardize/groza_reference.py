"""Compare Groza's visible surfaces to original and shaped Lan geometry.

Run with Blender --background --disable-autoexec --python-exit-code 1 --python
 tools/standardize/groza_reference.py [-- --groza FILE --prior FILE --shaped FILE].
All sections are exact edge/plane intersections of evaluated triangles.
"""
import argparse
import json
import sys
from pathlib import Path

import bpy
import numpy as np

ROOT = Path.cwd()
OUT = ROOT / '.cache/standardize/groza-physique/reference.json'
GROZA = {'shoulder':'leftUpperArm', 'elbow':'leftLowerArm', 'wrist':'leftHand',
         'thigh':'leftUpperLeg', 'knee':'leftLowerLeg', 'ankle':'leftFoot'}
LAN = {'shoulder':'Lan/Upperarm_L', 'elbow':'Lan/Lowerarm_L', 'wrist':'Lan/Hand_L',
       'thigh':'Lan/Upperleg_L', 'knee':'Lan/Lowerleg_L', 'ankle':'Lan/Foot_L'}


def load_meshes(path, reference):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(path.resolve()))
    deps = bpy.context.evaluated_depsgraph_get()
    rig = next(obj for obj in bpy.data.objects if obj.type == 'ARMATURE').evaluated_get(deps)
    names = GROZA if reference else LAN
    joints = {key: np.array(rig.matrix_world @ rig.pose.bones[name].head) for key, name in names.items()}
    wanted = {'Skin', 'Dress', 'Stockings', 'Trim'} if reference else {'StudioBody'}
    meshes = {}
    for obj in bpy.data.objects:
        if obj.type != 'MESH' or obj.name not in wanted:
            continue
        evaluated = obj.evaluated_get(deps)
        mesh = evaluated.to_mesh()
        vertices = np.asarray([evaluated.matrix_world @ vert.co for vert in mesh.vertices])
        mesh.calc_loop_triangles()
        triangles = np.asarray([triangle.vertices[:] for triangle in mesh.loop_triangles], dtype=np.int32)
        meshes[obj.name] = (vertices, triangles)
        evaluated.to_mesh_clear()
    if not meshes:
        raise ValueError(f'No expected body mesh in {path}')
    return joints, meshes


def section(meshes, names, axis, value, mask=None):
    """Intersect every triangle edge with one coordinate plane, in world metres."""
    intersections = []
    for name in names:
        if name not in meshes:
            continue
        vertices, triangles = meshes[name]
        tri = vertices[triangles]
        for a, b in ((0, 1), (1, 2), (2, 0)):
            start, end = tri[:, a], tri[:, b]
            da, db = start[:, axis] - value, end[:, axis] - value
            valid = ((da <= 0) & (db >= 0) | (da >= 0) & (db <= 0)) & (np.abs(da-db) > 1e-12)
            ratio = da[valid] / (da[valid] - db[valid])
            intersections.append(start[valid] + ratio[:, None] * (end[valid] - start[valid]))
    if not intersections:
        return np.empty((0, 3))
    points = np.concatenate(intersections)
    return points if mask is None else points[mask(points)]


def profile(points):
    if len(points) < 12:
        return None
    spans = np.ptp(points, axis=0) * 1000
    return {'width_mm': round(float(spans[0]), 2), 'depth_mm': round(float(spans[1]), 2),
            'height_mm': round(float(spans[2]), 2), 'intersections': len(points)}


def pick_band(meshes, names, lower, upper, shoulder_x, criterion):
    candidates = []
    for z in np.linspace(lower, upper, 61):
        points = section(meshes, names, 2, z, lambda p: np.abs(p[:, 0]) < shoulder_x + .02)
        item = profile(points)
        # Tiny isolated trim/straps are not a complete torso envelope.
        if item and item['width_mm'] > 65:
            item['at_z_m'] = round(float(z), 5)
            candidates.append(item)
    return (max if criterion == 'max_depth' else min)(candidates, key=lambda p:
            p['depth_mm'] if criterion == 'max_depth' else p['width_mm']) if candidates else None


def measure(path, reference):
    joints, meshes = load_meshes(path, reference)
    bottom, top = joints['thigh'][2], joints['shoulder'][2]
    span = top - bottom
    torso = ['Skin', 'Dress', 'Trim'] if reference else ['StudioBody']
    waist = ['Trim'] if reference else ['StudioBody']
    result = {'anchors_world_m': {k: np.round(v, 6).tolist() for k, v in joints.items()},
              'segments_mm': {}, 'sections': {}}
    for a, b in [('shoulder','elbow'), ('elbow','wrist'), ('thigh','knee'), ('knee','ankle')]:
        result['segments_mm'][f'{a}_{b}'] = round(float(np.linalg.norm(joints[a]-joints[b])*1000), 2)
    result['sections']['chest_max_depth'] = pick_band(meshes, torso, bottom+.68*span,
                                                        bottom+.87*span, abs(joints['shoulder'][0]), 'max_depth')
    result['sections']['waist_clothed' if reference else 'waist'] = pick_band(
        meshes, waist, bottom+.43*span, bottom+.56*span, abs(joints['shoulder'][0]), 'min_width')
    if reference:
        result['sections']['waist_bare'] = None
    for name,a,b,fraction in [('thigh','thigh','knee',.35), ('calf','knee','ankle',.4)]:
        z = joints[a][2]*(1-fraction) + joints[b][2]*fraction
        # Split at centreline, preserving the full inner edge of the limb.
        points = section(meshes, ['Skin'] if reference else ['StudioBody'], 2, z,
                         lambda p: p[:, 0] >= 0)
        result['sections'][name] = {'at_z_m': round(float(z),5), **(profile(points) or {})}
    for name,a,b in [('upper_arm','shoulder','elbow'), ('forearm','elbow','wrist')]:
        x = (joints[a][0]+joints[b][0])/2
        points = section(meshes, ['Skin'] if reference else ['StudioBody'], 0, x,
                         lambda p: p[:, 2] > top-.2)
        result['sections'][name] = {'at_x_m': round(float(x),5), **(profile(points) or {})}
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--groza', type=Path, default=ROOT/'.cache/mmd/groza.glb')
    parser.add_argument('--prior', type=Path, default=ROOT/'.cache/standardize/body-compare/Lan-fitted.glb')
    parser.add_argument('--shaped', type=Path, default=ROOT/'assets/local/standardized/Studio character.glb')
    args = parser.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    data = {'Groza': measure(args.groza, True), 'Prior': measure(args.prior, False),
            'Shaped': measure(args.shaped, False),
            'method': {'units':'millimetres; coordinates Blender world metres',
                       'sections':'exact triangle-edge/plane intersections',
                       'registration':'upper-leg to shoulder joint span, evaluated pose',
                       'chest':'maximum depth across 0.68–0.87 span, restricted to shoulder width + 20mm',
                       'waist':'minimum width across 0.43–0.56 span; Groza Trim is clothed envelope only',
                       'limbs':'one side, midpoint for arms, 35% thigh and 40% calf; skin surface',
                       'limits':'Groza body is partial and includes fitted garment; no bare waist or glute measurement. Clothing may affect chest.'}}
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, indent=2), encoding='utf-8')
    print(json.dumps(data, indent=2), flush=True)


if __name__ == '__main__':
    main()
