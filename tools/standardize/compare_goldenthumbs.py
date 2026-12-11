"""Fit the CC0 GoldenThumbs body to the same head and ground plane used by the studio."""
import json
import math
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector


ROOT = Path.cwd()
SOURCE = ROOT / 'assets/local/standardized/body-sources/GoldenThumbs/characterbase_fem.blend'
OUT = ROOT / '.cache/standardize/body-compare'
OUT.mkdir(parents=True, exist_ok=True)


def open_rings(mesh):
    neighbors = {}
    for edge in mesh.edges:
        if edge.is_boundary:
            a, b = edge.verts
            neighbors.setdefault(a, set()).add(b)
            neighbors.setdefault(b, set()).add(a)
    remaining = set(neighbors)
    rings = []
    while remaining:
        first = min(remaining, key=lambda v: tuple(v.co))
        ring, here, previous = [], first, None
        while here in remaining and len(neighbors[here]) == 2:
            ring.append(here)
            remaining.remove(here)
            following = min(neighbors[here] - {previous}, key=lambda v: tuple(v.co))
            previous, here = here, following
        if ring and here == first:
            rings.append(ring)
        else:
            remaining.discard(here)
    return rings


def coordinates(ring):
    return np.array([list(v.co) for v in ring])


def angle(point, center):
    return math.atan2(point[1] - center[1], point[0] - center[0]) % math.tau


def perimeter(points):
    return np.linalg.norm(points - np.roll(points, 1, axis=0), axis=1).sum()


def ring_point(points, center, theta):
    """Intersect a ray with the polygon, interpolating the actual edge in 3D."""
    ray = np.array([math.cos(theta), math.sin(theta)])
    for a, b in zip(points, np.roll(points, -1, axis=0)):
        edge = b - a
        d = ray[0] * edge[1] - ray[1] * edge[0]
        if abs(d) < 1e-10:
            continue
        offset = a[:2] - center
        t = (offset[0] * ray[1] - offset[1] * ray[0]) / d
        if -1e-7 <= t <= 1 + 1e-7:
            p = a + t * edge
            if (p[:2] - center) @ ray > 0:
                return p
    raise ValueError('Non-star-shaped neck boundary')


def bridge(mesh, lower, upper, center):
    low = sorted(lower, key=lambda v: angle(v.co, center))
    high = sorted(upper, key=lambda v: angle(v.co, center))
    i = j = 0
    while i < len(low) or j < len(high):
        a, b = low[i % len(low)], high[j % len(high)]
        next_low = (angle(low[(i+1) % len(low)].co, center) + (math.tau if i+1 == len(low) else 0)
                    if i < len(low) else math.inf)
        next_high = (angle(high[(j+1) % len(high)].co, center) + (math.tau if j+1 == len(high) else 0)
                     if j < len(high) else math.inf)
        if next_low <= next_high:
            i += 1
            verts = (a, low[i % len(low)], b)
        else:
            j += 1
            verts = (a, high[j % len(high)], b)
        if mesh.faces.new(verts).calc_area() < 1e-11:
            raise ValueError('Collapsed collar triangle')


bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(ROOT / 'output/Kestern/Kestern.glb'))
head = bpy.data.objects['Head']
head_mesh = bmesh.new()
head_mesh.from_mesh(head.data)
head_mesh.transform(head.matrix_world)
bmesh.ops.remove_doubles(head_mesh, verts=list(head_mesh.verts), dist=.000005)
head_ring = min(open_rings(head_mesh), key=lambda r: coordinates(r)[:, 2].min())
target = coordinates(head_ring)
assert len(target) == 14 and 1.418 < target[:, 2].min() < 1.42
head_mesh.free()

with bpy.data.libraries.load(str(SOURCE), link=False) as (_, chosen):
    chosen.objects = ['Character']
donor = chosen.objects[0]
bpy.context.collection.objects.link(donor)
evaluated = donor.evaluated_get(bpy.context.evaluated_depsgraph_get())
body = bmesh.new()
body.from_mesh(evaluated.data)
body.transform(evaluated.matrix_world)
# Section through the upper neck below the rounded cap, in the artist's original meters.
cut = 1.255
floor = min(v.co.z for v in body.verts)
bmesh.ops.bisect_plane(body, geom=list(body.verts)+list(body.edges)+list(body.faces),
                       plane_co=(0, 0, cut), plane_no=(0, 0, 1), clear_outer=True, dist=1.e-7)
rings = open_rings(body)
assert len(rings) == 1
lower = rings[0]
raw = coordinates(lower)
center = (target[:, :2].max(axis=0) + target[:, :2].min(axis=0)) * .5
source_center = (raw[:, :2].max(axis=0) + raw[:, :2].min(axis=0)) * .5
drop = .027
scale = (target[:, 2].mean() - drop) / (cut - floor)
for v in body.verts:
    xy = (np.asarray(v.co)[:2] - source_center) * scale + center
    v.co = (*xy, (v.co.z - floor) * scale)
registered = coordinates(lower)
cut_world = registered[:, 2].mean()
theta_samples = np.linspace(0, math.tau, 360, endpoint=False)
radial_errors = [np.linalg.norm(ring_point(registered, center, t)[:2] -
                                ring_point(target, center, t)[:2]) for t in theta_samples]
# Ease the body over its last 7.5 cm and bridge both unequal loops at the head's real points.
for v in body.verts:
    t = np.clip((v.co.z - cut_world + .075) / .075, 0., 1.)
    if t == 0:
        continue
    theta = angle(v.co, center)
    offset = ring_point(target, center, theta)[:2] - ring_point(registered, center, theta)[:2]
    v.co.x, v.co.y = np.asarray(v.co)[:2] + offset * (.62 * t*t*(3-2*t))
joined = [body.verts.new(tuple(p)) for p in target]
bridge(body, lower, joined, center)
bmesh.ops.recalc_face_normals(body, faces=list(body.faces))
seams = open_rings(body)
assert len(seams) == 1 and len(seams[0]) == 14
seam = coordinates(seams[0])
seam_gap = np.linalg.norm(seam[:, None] - target[None, :], axis=-1).min(axis=1).max()
assert seam_gap < 1.e-6
result = {
    'body': 'GoldenThumbs · Feminine Humanoid base mesh',
    'source': 'https://opengameart.org/content/feminine-humanoid-base-mesh',
    'license': 'CC0', 'sourceRigged': bool(donor.vertex_groups),
    'heightScale': float(scale), 'bridgeHeightMm': 1000*drop,
    'sourceNeckVerticesAtCut': len(lower), 'headNeckVertices': len(target),
    'sourceNeckPerimeterMmAtScale': float(1000*perimeter(registered)),
    'headNeckPerimeterMm': float(1000*perimeter(target)),
    'centeredRadialGapBeforeFitRmsMm': float(1000*np.sqrt(np.mean(np.square(radial_errors)))),
    'centeredRadialGapBeforeFitMaxMm': float(1000*max(radial_errors)),
    'joinedSeamGapMaxMm': float(1000*seam_gap),
}
mesh = bpy.data.meshes.new('GoldenThumbs fitted skin')
body.to_mesh(mesh)
body.free()
fitted = bpy.data.objects.new('Fitted GoldenThumbs', mesh)
bpy.context.collection.objects.link(fitted)
for poly in mesh.polygons:
    poly.use_smooth = True
for obj in bpy.context.scene.objects:
    if obj.type == 'MESH':
        obj.hide_render = obj not in (head, fitted)
bpy.ops.object.select_all(action='DESELECT')
head.select_set(True)
fitted.select_set(True)
bpy.ops.export_scene.gltf(filepath=str(OUT/'GoldenThumbs-fitted.glb'), use_selection=True,
                          export_skins=False, export_morph=False, export_animations=False)
scene = bpy.context.scene
scene.render.engine = 'BLENDER_WORKBENCH'
scene.display.shading.color_type = 'SINGLE'
scene.display.shading.single_color = (.7, .6, .55)
scene.display.shading.light = 'STUDIO'
scene.render.resolution_x, scene.render.resolution_y = 700, 1000
scene.render.resolution_percentage = 100
bpy.ops.object.camera_add()
cam = bpy.context.object
cam.data.type = 'ORTHO'
scene.camera = cam
for name, pos, aim, span in [
        ('front', (0,-5,.86), (0,0,.86), 1.9),
        ('side', (5,0,.86), (0,0,.86), 1.9),
        ('neck', (1.8,-3,1.55), (0,.025,1.45), .45)]:
    cam.location = pos
    cam.rotation_euler = (Vector(aim) - cam.location).to_track_quat('-Z','Y').to_euler()
    cam.data.ortho_scale = span
    scene.render.filepath = str(OUT/f'golden-fitted-{name}.png')
    bpy.ops.render.render(write_still=True)
(OUT/'golden-fit.json').write_text(json.dumps(result, indent=2)+'\n', encoding='utf-8')
print(json.dumps(result), flush=True)
