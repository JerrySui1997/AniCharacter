"""Build an independently tessellated hair surface and deform it with editable lock guides."""
import json

import bpy
from mathutils.bvhtree import BVHTree
import numpy as np

from .geometry import make_rings, path_tangents, ring_topology, transported_axes
from .strand import HARD_CREASE, ridge_column, surface_colors
from .surface import retessellate, stitch_panels


def store_surface(obj, guide, anchor):
    points, faces, normals = guide['surface']
    _, first = np.unique(np.sort(faces, axis=1), axis=0, return_index=True)
    first.sort()
    faces, normals = faces[first], normals[first]
    obj['fitSource'] = guide['surfaceName']
    obj['fitVertices'] = (points - anchor).ravel().tolist()
    obj['fitFaces'] = faces.ravel().tolist()
    obj['fitNormals'] = normals.ravel().tolist()
    obj['fitRest'] = (guide['points'] - anchor).ravel().tolist()
    obj['fitWidths'] = np.asarray(guide['width']).tolist()
    obj['fitRolls'] = np.asarray(guide['roll']).tolist()
    if 'colors' in guide:
        obj['fitColors'] = np.asarray(guide['colors']).ravel().tolist()


def _unit(v):
    return v / np.maximum(1e-15, np.linalg.norm(v, axis=-1, keepdims=True))


def _sample_shading(points, faces, original, indices, corners):
    # Sample from inside each target face to preserve which side of a crease
    # supplied a corner normal. Keep different normals on a shared UV seam.
    tree = BVHTree.FromPolygons(original.tolist(), indices.tolist(), all_triangles=True)
    p = points[faces]
    lookup = (p * .9995 + p.mean(1)[:, None, :] * .0005).reshape(-1, 3)
    nearest = [tree.find_nearest(tuple(q)) for q in lookup]
    ids = np.array([v[2] for v in nearest])
    q = np.array([v[0][:] for v in nearest])
    a, b, c = original[indices[ids]].transpose(1, 0, 2)
    e, f, delta = b - a, c - a, q - a

    def dot(x, y):
        return np.sum(x * y, axis=1)
    ee, ef, ff = dot(e, e), dot(e, f), dot(f, f)
    den = np.maximum(1e-32, ee * ff - ef**2)
    u = (ff * dot(delta, e) - ef * dot(delta, f)) / den
    v = (ee * dot(delta, f) - ef * dot(delta, e)) / den
    w = np.clip(np.column_stack([1 - u - v, u, v]), 0., 1.)
    return _unit(np.einsum('ni,nij->nj', w, corners[ids])).reshape(-1, 3, 3)


def _frame(points, roll, side, index, f):
    tangent = path_tangents(points)
    axes = transported_axes(tangent, side)
    normal = np.cross(tangent, axes)
    axes = axes * np.cos(roll[:, None]) + normal * np.sin(roll[:, None])
    forward = _unit(tangent[index] * (1 - f) + tangent[index + 1] * f)
    right = axes[index] * (1 - f) + axes[index + 1] * f
    right = _unit(right - forward * np.sum(right * forward, axis=1, keepdims=True))
    return np.stack([right, np.cross(forward, right), forward], axis=2)


def _fit(obj, guide, settings, target):
    source = np.asarray(obj['fitVertices']).reshape(-1, 3)
    original_faces = np.asarray(obj['fitFaces'], int).reshape(-1, 3)
    shading = np.asarray(obj['fitNormals']).reshape(-1, 3, 3)
    if obj.get('fitLockedTopology'):
        vertices, faces, normals = source, original_faces, shading
    else:
        vertices, faces = retessellate(source, original_faces, target)
        normals = _sample_shading(vertices, faces, source, original_faces, shading)
    rest = np.asarray(obj['fitRest']).reshape(-1, 3)
    base_radius = np.asarray(obj['fitWidths'])
    base_roll = np.asarray(obj['fitRolls'])
    points, radius, roll = guide['points'], guide['width'], np.asarray(guide['roll'])
    if len(points) != len(rest):
        # Preserve the binding if an artist inserts or deletes control points.
        t, s = np.linspace(0, 1, len(rest)), np.linspace(0, 1, len(points))
        points = np.column_stack([np.interp(t, s, c) for c in points.T])
        radius, roll = np.interp(t, s, radius), np.interp(t, s, roll)
    edges = np.diff(rest, axis=0)
    squares = np.sum(edges**2, axis=1)
    offset = vertices[:, None, :] - rest[None, :-1, :]
    weights = np.clip(np.einsum('nki,ki->nk', offset, edges) / np.maximum(squares, 1e-18), 0., 1.)
    separation = offset - weights[:, :, None] * edges
    seg = np.argmin(np.sum(separation**2, axis=2), axis=1)
    frac = weights[np.arange(len(vertices)), seg, None]
    arc = np.r_[0., np.cumsum(np.sqrt(squares))]
    along = (arc[seg] + frac[:, 0] * (arc[seg + 1] - arc[seg])) / max(arc[-1], 1e-9)
    rest_axes = _frame(rest, base_roll, guide['side'], seg, frac)
    axes = _frame(points, roll, guide['side'], seg, frac)
    twist = np.radians(settings['twist']) * along
    x, y = axes[:, :, 0].copy(), axes[:, :, 1].copy()
    axes[:, :, 0] = x * np.cos(twist[:, None]) + y * np.sin(twist[:, None])
    axes[:, :, 1] = y * np.cos(twist[:, None]) - x * np.sin(twist[:, None])
    radius_ratio = radius / np.maximum(base_radius, 1e-10)
    scale = (radius_ratio[seg] * (1 - frac[:, 0]) + radius_ratio[seg + 1] * frac[:, 0]) * (1 - settings['tip_taper'] * along**2)
    scales = np.column_stack([settings['width_scale'] * scale, settings['depth_scale'] * scale, np.ones(len(scale))])
    center = (1 - frac) * rest[seg] + frac * rest[seg + 1]
    local = np.einsum('nji,nj->ni', rest_axes, vertices - center)
    result = (1 - frac) * points[seg] + frac * points[seg + 1] + np.einsum('nij,nj->ni', axes, local * scales)
    nlocal = np.einsum('nfji,nfj->nfi', rest_axes[faces], normals)
    normals = _unit(np.einsum('nfij,nfj->nfi', axes[faces], nlocal / scales[faces]))
    width = base_radius[seg] * (1 - frac[:, 0]) + base_radius[seg + 1] * frac[:, 0]
    uv = np.column_stack([np.clip(.5 + local[:, 0] / (2 * np.maximum(width, 1e-5)), 0, 1), along])
    return result, faces, normals, uv[faces], along, vertices


def _procedural(guide, settings):
    rings, t = make_rings(guide, steps=settings['steps'], sides=settings['sides'], profile='LENS',
                         width_scale=settings['width_scale'], depth_scale=settings['depth_scale'],
                         twist=settings['twist'], tip_taper=settings['tip_taper'], spacing=settings['spacing'])
    faces, uv = ring_topology(len(rings), settings['sides'])
    adjusted = False
    if guide['authored']:
        from .blender_hair import resolve_folded_sections
        rings, adjusted = resolve_folded_sections(rings, faces)
    vertices = rings.reshape(-1, 3)
    tris, coords = [], []
    for face, face_uv in zip(faces, uv):
        for k in range(1, len(face) - 1):
            tris.append((face[0], face[k], face[k + 1]))
            coords.append((face_uv[0], face_uv[k], face_uv[k + 1]))
    tris = np.asarray(tris)
    a, b, c = vertices[tris].transpose(1, 0, 2)
    face_normals = np.cross(b - a, c - a)
    normals = np.zeros_like(vertices)
    for indices in tris.T:
        np.add.at(normals, indices, face_normals)
    corners = _unit(normals)[tris]
    if guide['authored'] and guide['authored']['ridge_crease'] >= HARD_CREASE:
        sides = settings['sides']
        column = ridge_column(sides)
        columns = tris % sides
        ridge = columns == column
        wall = np.ptp(tris // sides, axis=1) > 0
        for neighbor in (column-1, column+1):
            sector = wall & np.any(ridge, axis=1) & np.any(columns == neighbor, axis=1)
            one_sided = np.zeros_like(vertices)
            for indices in tris[sector].T:
                np.add.at(one_sided, indices, face_normals[sector])
            crease = ridge & sector[:, None]
            corners[crease] = _unit(one_sided[tris[crease]])
    return vertices, tris, corners, np.asarray(coords), t, adjusted


def build_surface_result(curves, settings, group, anchor, material, name):
    from .blender_hair import read_curve
    guides = [read_curve(obj) for obj in curves]
    free = {i: _procedural(g, settings) for i, (obj, g) in enumerate(zip(curves, guides)) if 'fitFaces' not in obj}
    free_faces = sum(len(data[1]) for data in free.values())
    locked = sum(len(obj['fitFaces']) // 3 for i, obj in enumerate(curves)
                 if i not in free and obj.get('fitLockedTopology'))
    weights = np.array([0 if i in free or obj.get('fitLockedTopology') else len(obj['fitFaces']) // 3
                        for i, obj in enumerate(curves)])
    fixed_faces = free_faces + locked
    budget = settings.get('triangle_budget', 0) or int(3 * weights.sum() + fixed_faces)
    available = budget - fixed_faces
    if available < np.count_nonzero(weights):
        raise ValueError("Increase the triangle budget or reduce the density of drawn locks")
    targets = (weights * available / max(1, weights.sum())).astype(int)
    targets[weights > 0] = np.maximum(1, targets[weights > 0])
    vertices = []
    faces = []
    shading = []
    coords = []
    colors = []
    face_ids = []
    offset = 0
    panels = []
    adjusted = 0
    for i, (obj, guide) in enumerate(zip(curves, guides)):
        if i in free:
            points, tris, normals, uv, stations, relaxed = free[i]
            t = np.repeat(stations, settings['sides'])
            adjusted += int(relaxed)
        else:
            points, tris, normals, uv, t, rest = _fit(obj, guide, settings, int(targets[i]))
        matrix = np.asarray(obj.matrix_world)
        vertices.append(points @ matrix[:3, :3].T + matrix[:3, 3] - anchor)
        normals = _unit(normals @ np.linalg.inv(matrix[:3, :3]))
        if np.linalg.det(matrix[:3, :3]) < 0:
            tris, normals, uv = tris[:, ::-1], normals[:, ::-1], uv[:, ::-1]
        if i not in free:
            panels.append((obj.get('fitSource', obj.name), rest, vertices[-1], tris, normals))
        faces.append(tris + offset)
        shading.append(normals)
        coords.append(uv)
        if i in free and guide['authored']:
            rgb = surface_colors(guide['authored'], stations, settings['sides']).reshape(-1, 3)
        elif obj.get('fitLockedTopology') and 'fitColors' in obj:
            rgb = np.asarray(obj['fitColors']).reshape(len(points), 3) * settings['color']
        else:
            tone = 1 - .035 * t + .025 * ((i * .61803399) % 1 - .5)
            rgb = tone[:, None] * settings['color']
        colors.append(np.column_stack([np.clip(rgb, 0, 1), np.ones(len(t))]))
        face_ids.extend([i] * len(tris))
        offset += len(points)
    all_faces = np.concatenate(faces)
    seam_count = stitch_panels(panels)
    if len(all_faces) > budget:
        raise ValueError(f"The selected border constraints need {len(all_faces)} triangles")
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(np.concatenate(vertices).tolist(), [], all_faces.tolist())
    mesh.update()
    mesh.polygons.foreach_set('use_smooth', np.ones(len(all_faces), dtype=bool))
    mesh.normals_split_custom_set(np.concatenate(shading).reshape(-1, 3).tolist())
    uv = mesh.uv_layers.new(name='Strand UV')
    uv.data.foreach_set('uv', np.concatenate(coords).astype(np.float32).ravel())
    attr = mesh.color_attributes.new(name='StrandTone', type='FLOAT_COLOR', domain='POINT')
    attr.data.foreach_set('color', np.concatenate(colors).astype(np.float32).ravel())
    mesh.color_attributes.active_color = attr
    mesh.attributes.new('strand_id', 'INT', 'FACE').data.foreach_set('value', face_ids)
    mesh.materials.append(material)
    result = bpy.data.objects.new(name, mesh)
    group.objects.link(result)
    result.location = anchor
    result['polygonHairResult'] = True
    result['surfaceFit'] = True
    if all(obj.get('fitLockedTopology') for obj in curves):
        result['strandConstruction'] = 'Closed fitted panels'
    result['strandCount'] = len(curves)
    result['adjustedLocks'] = adjusted
    result['partSlot'] = 'hair'
    result['sharedBorderPairs'] = seam_count
    result['strandNames'] = json.dumps([c.name for c in curves], ensure_ascii=False)
    return result, None
