"""Blender I/O for editable guides and rigid hair parts."""
from pathlib import Path
import json

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

from .geometry import make_rings, mesh_islands, path_tangents, ring_topology, segment_budget, trace_island, transported_axes
from .strand import HARD_CREASE, read_settings, ridge_column, surface_colors


def collection(name, parent=None):
    parent = parent or bpy.context.scene.collection
    group = bpy.data.collections.new(name)
    parent.children.link(group)
    return group


def source_surface(obj, material=None, selected=False, uv_name=None, *, shading=False):
    if obj.type != 'MESH':
        raise ValueError("Select a polygon mesh to trace")
    if selected:
        if obj.mode == 'EDIT':
            obj.update_from_editmode()
        mesh = obj.data
    else:
        mesh = obj.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    mesh.calc_loop_triangles()
    selected_tris = [tri for tri in mesh.loop_triangles
                     if (not selected or mesh.polygons[tri.polygon_index].select)
                     and (material is None or (len(mesh.materials) > tri.material_index and mesh.materials[tri.material_index]
                                               and mesh.materials[tri.material_index].name == material))]
    faces = [tuple(tri.vertices) for tri in selected_tris]
    if not faces:
        raise ValueError(f"{obj.name} has no triangles matching the material or face selection")
    vertices = np.array([obj.matrix_world @ vert.co for vert in mesh.vertices], float)
    surface = (vertices, faces)
    if uv_name:
        uv_layer = mesh.uv_layers.get(uv_name)
        if uv_layer is None:
            raise ValueError(f"{obj.name} has no UV layer named {uv_name}")
        uv = np.array([corner.uv[:] for corner in uv_layer.data], dtype=float)
        surface += (uv[np.array([t.loops[:] for t in selected_tris])],)
    if shading:
        local = np.asarray([n.vector[:] for n in mesh.corner_normals])
        normal_matrix = np.asarray(obj.matrix_world.to_3x3().inverted_safe().transposed())
        world = local @ normal_matrix.T
        world /= np.maximum(np.linalg.norm(world, axis=1, keepdims=True), 1e-12)
        surface += (world[np.asarray([t.loops[:] for t in selected_tris])],)
    return surface


def trace_mesh(obj, material=None, stations=11, scalp=None, selected=False, uv_name=None, flow="AUTO"):
    *surface, shading = source_surface(obj, material, selected, uv_name, shading=True)
    guides, skipped = [], []
    for i, (points, tri, uv, ids) in enumerate(mesh_islands(*surface, face_ids=True)):
        try:
            try:
                guide = trace_island(points, tri, stations, scalp, uv, flow)
            except ValueError:
                # A short tip or a narrow seam can still supply a useful guide surface.
                _, _, axes = np.linalg.svd(points - points.mean(0), full_matrices=False)
                along = (points - points.mean(0)) @ axes[0]
                ends = points[[np.argmin(along), np.argmax(along)]]
                if (np.linalg.norm(ends[0] - ends[1]) < 1e-7):
                    raise ValueError("Zero-length surface")
                if ends[0, 2] < ends[1, 2]:
                    ends = ends[::-1]
                half = max(.0001, np.ptp(points @ axes[1]) * .5)
                guide = dict(points=ends, width=np.full(2, half), depth=np.full(2, half * .12),
                             side=axes[1], roll=np.zeros(2), flow='PATCH')
            guide['surface'] = (points, tri, shading[ids])
            guide['surfaceName'] = obj.name
            guide["name"] = f"{obj.name} {i + 1:03d}"
            guide["source_faces"] = len(tri)
            guides.append(guide)
        except ValueError as err:
            skipped.append(f"{obj.name} island {i + 1}: {err}")
    return guides, skipped


def crown_underlay(obj, anchor, count=16, outer_surfaces=()):
    """Fit an inner layer between the scalp and the outer crown of the guide hair."""
    vertices, faces = source_surface(obj)
    anchor = np.asarray(anchor, float)
    nearby = vertices[np.linalg.norm(vertices[:, :2] - anchor[:2], axis=1) < .19]
    if len(nearby) < 12:
        raise ValueError("Place the hair mount inside the head or select its rest bone")
    top = np.max(nearby[:, 2])
    height = top - anchor[2]
    if not .04 < height < .55:
        raise ValueError("The crown needs a human-scale head mesh and a mount near the upper neck")
    crown = nearby[nearby[:, 2] > top - min(.028, height * .14)]
    xy = (crown[:, :2].max(0) + crown[:, :2].min(0)) / 2
    tree = BVHTree.FromPolygons(vertices.tolist(), faces, all_triangles=True)
    shells = []
    upper = []
    for points, faces in outer_surfaces:
        local = points[np.linalg.norm(points[:, :2] - xy, axis=1) < .14]
        if len(local):
            upper.append(local)
            shells.append(BVHTree.FromPolygons(points.tolist(), faces, all_triangles=True))
    lift = 0.
    apex = xy.copy()
    if upper:
        upper = np.concatenate(upper)
        hair_top = min(np.max(upper[:, 2]), top + .065)
        lift = max(0., hair_top - .004 - top)
        highest = upper[upper[:, 2] > hair_top - .005]
        if len(highest):
            apex = xy + np.clip(np.mean(highest[:, :2], axis=0) - xy, -.025, .025)
    data = []
    for i in range(count):
        angle = 2 * np.pi * i / count
        radial = np.array([np.sin(angle), -np.cos(angle), 0.])
        side = np.array([np.cos(angle), np.sin(angle), 0.])
        forehead = max(0., np.cos(angle))
        nape = max(0., -np.cos(angle))
        end = anchor[2] + height * (.48 + .22 * forehead - .22 * nape)
        points = []
        width = []
        depth = []
        for n, t in enumerate(np.linspace(0, 1, 12)):
            scalp_z = top - .0005 - (top - end) * t**1.55
            z = scalp_z + lift * (1 - t)**1.6
            origin = np.r_[xy, scalp_z] + radial * .35
            hit = tree.ray_cast(Vector(origin), Vector(-radial), .65)[0]
            if hit is None:
                if n > 1:
                    continue
                radius = .0015
            else:
                hit = np.asarray(hit)
                radius = float(np.dot(hit[:2] - xy, radial[:2]))
                if radius < .0005:
                    continue
            origin = np.r_[xy, z] + radial * .35
            if shells and t < .9:
                envelope = []
                for shell in shells:
                    surface = shell.ray_cast(Vector(origin), Vector(-radial), .65)[0]
                    if surface is not None:
                        envelope.append(np.dot(np.asarray(surface)[:2] - xy, radial[:2]))
                if envelope:
                    clearance = np.clip(max(envelope) - .004 - radius, 0., .065)
                    radius += clearance * min(1., (.9 - t) / .35)
            center = xy + (apex - xy) * max(0., 1 - t * 3)
            if not n:
                radius = .001
            point = np.r_[center, z] + radial * (radius + .0008)
            half = max(.001, radius * np.sin(np.pi / count) * 1.40)
            points.append(point)
            width.append(half)
            depth.append(max(.00045, min(.0022, half * .10)))
        if len(points) >= 4:
            data.append({"name": f"Underlayer {i + 1:02d}", "points": np.array(points), "width": np.array(width),
                         "depth": np.array(depth), "roll": np.zeros(len(points)), "side": side,
                         "source_faces": 0, "flow": "scalp"})
    if len(data) < count // 2:
        raise ValueError("The chosen scalp surface has insufficient crown coverage")
    return data


def guide_curve(guide, group, anchor):
    name = guide["name"]
    data = bpy.data.curves.new(name, 'CURVE')
    data.dimensions = '3D'
    spline = data.splines.new('POLY')
    spline.points.add(len(guide["points"]) - 1)
    baseline = float(max(guide["width"]))
    for i, point in enumerate(spline.points):
        point.co = (*[float(v) for v in guide["points"][i] - anchor], 1.)
        point.radius = float(guide["width"][i] / baseline)
        point.tilt = float(guide["roll"][i])
    obj = bpy.data.objects.new(name, data)
    group.objects.link(obj)
    obj.location = anchor
    obj["polygonHairGuide"] = True
    obj["widthMetres"] = baseline
    obj["initialSide"] = list(guide["side"])
    obj["depthRatios"] = (np.asarray(guide["depth"]) / guide["width"]).tolist()
    obj["bendRatios"] = (np.asarray(guide.get("bend", np.zeros(len(guide["width"])))) / guide["width"]).tolist()
    obj["sourceFaces"] = guide.get("source_faces", 0)
    obj["traceAxis"] = guide.get("flow", "drawn")
    if 'surface' in guide:
        from .fitted import store_surface
        store_surface(obj, guide, anchor)
    obj.hide_render = True
    return obj


def read_curve(obj):
    if obj.type != 'CURVE' or len(obj.data.splines) != 1:
        raise ValueError(f"{obj.name} must have a single open spline")
    spline = obj.data.splines[0]
    if spline.use_cyclic_u:
        raise ValueError(f"{obj.name} needs an open root and tip")
    if spline.type == 'BEZIER':
        # Use the artist's handles, including manually placed VECTOR handles.
        from mathutils.geometry import interpolate_bezier
        handles = spline.bezier_points
        if len(handles) < 2:
            raise ValueError("Draw at least two curve points")
        coords = []
        widths = []
        rolls = []
        for a, b in zip(handles, list(handles)[1:]):
            span = interpolate_bezier(a.co, a.handle_right, b.handle_left, b.co, 6)
            for j, p in enumerate(span[:-1]):
                coords.append(tuple(p))
                widths.append((1 - j / 5) * a.radius + j / 5 * b.radius)
                rolls.append((1 - j / 5) * a.tilt + j / 5 * b.tilt)
        coords.append(tuple(handles[-1].co))
        widths.append(handles[-1].radius)
        rolls.append(handles[-1].tilt)
    elif spline.type == 'POLY':
        coords = [tuple(p.co)[:3] for p in spline.points]
        widths = [p.radius for p in spline.points]
        rolls = [p.tilt for p in spline.points]
    else:
        raise ValueError("Use a poly or Bézier guide")
    points = np.asarray(coords)
    if len(points) < 2:
        raise ValueError("Draw at least two guide points")
    ratios = np.asarray(obj.get("depthRatios", [.22]), float)
    reference_width = obj.get("widthMetres", .012)
    widths = np.maximum(np.asarray(widths) * reference_width, .00006)
    depth = widths * np.interp(np.linspace(0, 1, len(widths)), np.linspace(0, 1, len(ratios)), ratios)
    bends = np.asarray(obj.get("bendRatios", [0.]), float)
    bend = widths * np.interp(np.linspace(0, 1, len(widths)), np.linspace(0, 1, len(bends)), bends)
    return {"name": obj.name, "points": points, "width": widths, "depth": depth, "roll": rolls,
            "side": np.asarray(obj.get("initialSide", [1., 0., 0.])), "bend": bend,
            "authored": read_settings(obj), "reference_width": reference_width}


def hair_material(name):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    shader = nodes.get('Principled BSDF')
    shader.inputs['Roughness'].default_value = .72
    colors = nodes.new('ShaderNodeVertexColor')
    colors.layer_name = 'StrandTone'
    mat.node_tree.links.new(colors.outputs['Color'], shader.inputs['Base Color'])
    return mat


def resolve_folded_sections(rings, faces):
    """Keep a closed strand from crossing itself at a folded or twisting station."""
    rows, sides = rings.shape[:2]
    probe = bpy.data.meshes.new('Hair section probe')
    try:
        probe.from_pydata(rings.reshape(-1, 3).tolist(), [], faces)
        probe.update()

        def intersections():
            probe.calc_loop_triangles()
            triangles = np.asarray([t.vertices[:] for t in probe.loop_triangles], int)
            points = np.asarray([p.co[:] for p in probe.vertices])
            tree = BVHTree.FromPolygons(points.tolist(), triangles.tolist(), all_triangles=True)
            affected = set()
            for a, b in tree.overlap(tree):
                if a < b and not set(triangles[a]).intersection(triangles[b]):
                    affected.update((triangles[a] // sides).tolist())
                    affected.update((triangles[b] // sides).tolist())
            return affected
        affected = intersections()
        if not affected:
            return rings, False
        initial = rings.copy()
        center = initial.mean(1)
        side = (initial[:, 0] - initial[:, sides // 2]) * .5
        aux = initial[:, 1] - initial[:, -1]
        tangents = path_tangents(center)
        transport = transported_axes(tangents, side[0])
        normal = np.cross(tangents, transport)
        guide_angles = np.unwrap(np.arctan2(np.sum(normal * side, axis=1),
                                 np.sum(transport * side, axis=1)), period=np.pi)
        angles = [guide_angles[0]]
        for a in guide_angles[1:]:
            angles.append(angles[-1] + np.clip(a - angles[-1], -.40, .40))
        theta = np.asarray(angles)[:, None]
        stable = transport * np.cos(theta) + normal * np.sin(theta)
        lift = np.cross(tangents, stable)
        width = np.linalg.norm(side, axis=1)
        thickness = np.maximum(.00007, np.linalg.norm(aux, axis=1) * .5 / np.sin(2 * np.pi / sides))
        phase = np.arange(sides) * 2 * np.pi / sides
        # Start on the local rings only; grow the repair to immediate neighbors
        # if smoothing one section exposes another folded quad.
        changes = np.zeros(rows, int)
        for _ in range(24):
            for j in affected:
                changes[j] += 1
            for j in np.flatnonzero(changes):
                weight = 1 - .35**changes[j]
                scale = .78**max(0, changes[j] - 1)
                safe = (stable[j][None, :] * (width[j] * np.cos(phase))[:, None] +
                        lift[j][None, :] * (thickness[j] * np.sin(phase))[:, None])
                rings[j] = center[j] + (1 - weight) * (initial[j] - center[j]) + weight * scale * safe
            probe.vertices.foreach_set('co', rings.astype(np.float32).ravel())
            probe.update()
            affected = intersections()
            if not affected:
                return rings, True
        # A nearly half-turn between two broad stations can require changing
        # the labels on every section past the fold. First try the whole lock
        # with consistent rotation and let it keep as much width as it can.
        edges = np.linalg.norm(np.diff(center, axis=0), axis=1)
        local_length = np.minimum(np.r_[edges[0], edges], np.r_[edges, edges[-1]])
        shrink = np.ones(rows)
        for _ in range(20):
            radius = np.maximum(.00006, np.minimum(width, local_length * 4) * shrink)
            height = np.maximum(.000035, np.minimum(thickness * shrink, radius * .8))
            rings[:] = (center[:, None, :] + stable[:, None, :] * (radius[:, None] * np.cos(phase))[:, :, None] +
                        lift[:, None, :] * (height[:, None] * np.sin(phase))[:, :, None])
            probe.vertices.foreach_set('co', rings.astype(np.float32).ravel())
            probe.update()
            affected = intersections()
            if not affected:
                return rings, True
            shrink[list(affected)] *= .65
        raise ValueError("Guide folds back through itself. Move its points apart or reduce width and tilt.")
    finally:
        bpy.data.meshes.remove(probe)


def guide_lofts(curves, settings, anchor):
    """A native Forma loft uses one closed analytic section per guide station."""
    guides = [read_curve(o) for o in curves]
    sides = settings['sides']
    minimum = len(curves) * (6 * sides + 2 * (sides - 2))
    budget = max(settings['triangle_budget'], minimum) if settings['triangle_budget'] else 0
    counts = segment_budget(guides, settings['steps'], settings['spacing'], sides, budget)
    result = []
    for obj, guide, count in zip(curves, guides, counts):
        rings, _ = make_rings(guide, steps=count, spacing=0., sides=sides, profile='LENS',
                              width_scale=settings['width_scale'], depth_scale=settings['depth_scale'],
                              tip_taper=settings['tip_taper'], twist=settings['twist'])
        matrix = np.asarray(obj.matrix_world)
        rings = rings @ matrix[:3, :3].T + matrix[:3, 3] - anchor
        if np.linalg.det(matrix[:3, :3]) < 0:
            rings = rings[:, ::-1, :]
        faces, _ = ring_topology(len(rings), sides)
        rings, _ = resolve_folded_sections(rings, faces)
        result.append((obj.name, rings))
    return result


def build_result(curves, settings, group, anchor, material, name='Polygon Hair'):
    if not curves:
        raise ValueError("Select one or more guides to build")
    if settings['profile'] == 'FITTED':
        if any('fitFaces' in obj for obj in curves):
            from .fitted import build_surface_result
            return build_surface_result(curves, settings, group, anchor, material, name)
        settings = dict(settings, profile='LENS')
    positions = []
    faces = []
    loops = []
    colors = []
    section_ids = []
    world_rings = []
    smooth_flags = []
    sharp_edges = set()
    relaxed = 0
    color = np.asarray(settings["color"])[:3]
    options = {k: settings[k] for k in ('steps', 'sides', 'width_scale',
                                        'depth_scale', 'twist', 'tip_taper', 'profile')}
    guides = [read_curve(obj) for obj in curves]
    counts = segment_budget(guides, options['steps'], settings.get(
        'spacing', .018), options['sides'], settings.get('triangle_budget', 0))
    options['spacing'] = 0
    for i, (obj, guide) in enumerate(zip(curves, guides)):
        options['steps'] = counts[i]
        rings, t = make_rings(guide, **options)
        matrix = np.asarray(obj.matrix_world)
        determinant = np.linalg.det(matrix[:3, :3])
        if not determinant:
            raise ValueError(f"{obj.name} has a collapsed scale axis")
        rings = rings @ matrix[:3, :3].T + matrix[:3, 3] - anchor
        mirrored = determinant < 0
        if mirrored:
            rings = rings[:, ::-1, :]
        local_faces, uvs = ring_topology(len(t), options['sides'])
        try:
            rings, changed = resolve_folded_sections(rings, local_faces)
        except ValueError as err:
            raise ValueError(f"{obj.name}: {err}") from err
        relaxed += int(changed)
        world_rings.append((obj.name, rings))
        n = len(positions)
        positions.extend(rings.reshape((-1, 3)).tolist())
        faces.extend(tuple(n + j for j in face) for face in local_faces)
        loops.extend(uvs)
        section_ids.extend([i] * len(local_faces))
        smooth_flags.extend([False] + [True] * (len(local_faces) - 2) + [False])
        if guide['authored']:
            sides = options['sides']
            if guide['authored']['ridge_crease'] >= HARD_CREASE:
                ridge = ridge_column(sides)
                if mirrored:
                    ridge = sides - 1 - ridge
                for row in range(len(t)-1):
                    vertex = n + row*sides + ridge
                    sharp_edges.add((vertex, vertex + sides))
            rgb = surface_colors(guide['authored'], t, options['sides'])
            if mirrored:
                rgb = rgb[:, ::-1, :]
        else:
            across = np.arange(options['sides']) * 2 * np.pi / options['sides']
            # A broad value shift and a longitudinal accent follow each lock's UV.
            stripe = .16 * np.maximum(0, np.cos(across - 1.18))**4
            phase = (i * .618033989) % 1
            brightness = (.84 + .15 * phase - .11 * t[:, None] + stripe[None, :] +
                          .12 * np.exp(-((t[:, None] - .38 - .022 * np.cos(across)[None, :]) / .12)**2))
            rgb = np.clip(color[None, None, :] * brightness[:, :, None], 0, 1)
        colors.extend(np.column_stack((rgb.reshape((-1, 3)), np.ones(rgb.size // 3))).ravel())
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(positions, [], faces)
    mesh.update()
    if sharp_edges:
        mesh.attributes.new('sharp_edge', 'BOOLEAN', 'EDGE').data.foreach_set(
            'value', [tuple(sorted(edge.vertices)) in sharp_edges for edge in mesh.edges])
    uv = mesh.uv_layers.new(name='Strand UV')
    uv.data.foreach_set('uv', [v for face_uv in loops for pair in face_uv for v in pair])
    attr = mesh.color_attributes.new(name='StrandTone', type='FLOAT_COLOR', domain='POINT')
    attr.data.foreach_set('color', np.asarray(colors, dtype=np.float32))
    mesh.color_attributes.active_color = attr
    attribute = mesh.attributes.new('strand_id', 'INT', 'FACE')
    attribute.data.foreach_set('value', section_ids)
    mesh.polygons.foreach_set('use_smooth', smooth_flags)
    mesh.materials.append(material)
    obj = bpy.data.objects.new(name, mesh)
    group.objects.link(obj)
    obj.location = anchor
    obj["polygonHairResult"] = True
    obj["strandCount"] = len(curves)
    obj["adjustedLocks"] = relaxed
    obj["ringRows"] = [r.shape[0] for _, r in world_rings]
    obj["ringSides"] = options['sides']
    obj["strandNames"] = json.dumps([curve.name for curve in curves], ensure_ascii=False)
    obj['partSlot'] = 'hair'
    return obj, world_rings


def save_part(result, filepath, credit=None):
    from struct import unpack_from, pack
    ctx = bpy.context
    ctx.view_layer.update()
    selection = list(ctx.selected_objects)
    active = ctx.view_layer.objects.active
    saved_matrix = result.matrix_world.copy()
    try:
        bpy.ops.object.select_all(action='DESELECT')
        result.select_set(True)
        if not result.select_get():
            raise ValueError("The result must be visible to export")
        ctx.view_layer.objects.active = result
        export_matrix = saved_matrix.copy()
        export_matrix.translation = Vector((0, 0, 0))
        result.matrix_world = export_matrix
        ctx.view_layer.update()
        status = bpy.ops.export_scene.gltf(filepath=str(filepath), export_format='GLB', use_selection=True,
                                           export_extras=True, export_skins=False, export_animations=False, export_yup=True,
                                           export_attributes=False, export_all_vertex_colors=False, export_active_vertex_color_when_no_material=True)
        if 'FINISHED' not in status:
            raise ValueError("Blender could not write the hair GLB")
    finally:
        result.matrix_world = saved_matrix
        ctx.view_layer.update()
        result.select_set(False)
        for obj in selection:
            obj.select_set(True)
        ctx.view_layer.objects.active = active
    path = Path(filepath)
    raw = path.read_bytes()
    size = unpack_from('<I', raw, 12)[0]
    manifest = json.loads(raw[20:20 + size])
    extras = manifest['asset'].setdefault('extras', {})
    extras['anicharacterPart'] = {'slot': 'hair'}
    if credit:
        extras['source'] = credit
        if credit.get('author'):
            manifest['asset']['copyright'] = 'Guide source by ' + credit['author']
    data = json.dumps(manifest, separators=(',', ':'), ensure_ascii=False).encode()
    data += b' ' * ((-len(data)) % 4)
    binary = raw[20 + size:]
    path.write_bytes(pack('<4sII', b'glTF', 2, 20 + len(data) + len(binary)) +
                     pack('<I4s', len(data), b'JSON') + data + binary)
