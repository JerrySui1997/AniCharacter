"""Compare visible hair surfaces in fixed views and render a pair of neutral portraits."""
import argparse
import json
from pathlib import Path
import sys

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from polygon_hair.blender_hair import source_surface


def parse_args():
    p = argparse.ArgumentParser()
    p.add_argument('--build', required=True, type=Path)
    p.add_argument('--face', type=Path)
    p.add_argument('--images', required=True, type=Path)
    p.add_argument('--part', type=Path, help="Alternate head-local hair GLB for a guide-edit comparison")
    p.add_argument('--report', type=Path)
    return p.parse_args(sys.argv[sys.argv.index('--') + 1:])


def joined(surfaces):
    points = []
    tris = []
    count = 0
    shading = []
    for vertices, faces, normals in surfaces:
        points.append(vertices)
        tris.append(np.asarray(faces) + count)
        shading.append(normals)
        count += len(vertices)
    v = np.concatenate(points)
    tri = np.concatenate(tris)
    used, ind = np.unique(tri, return_inverse=True)
    return v[used], ind.reshape(-1, 3), np.concatenate(shading)


def surface_distances(source, target):
    points, faces, _ = source
    triangles = points[faces]
    weights = np.linalg.norm(np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0]), axis=1)
    rng = np.random.default_rng(167)
    sample = triangles[rng.choice(len(faces), 18000, p=weights / weights.sum())]
    u, v = rng.random((2, len(sample)))
    root = np.sqrt(u)
    p = sample[:, 0] * (1 - root[:, None]) + sample[:, 1] * (root * (1 - v))[:, None] + sample[:, 2] * (root * v)[:, None]
    tree = BVHTree.FromPolygons(target[0].tolist(), target[1].tolist(), all_triangles=True)
    mm = 1000 * np.array([tree.find_nearest(tuple(q))[3] for q in p])
    return {k: round(float(np.percentile(mm, rule)), 3) for k, rule in [('p50', 50), ('p95', 95), ('p99', 99)]}


def project(x, normal):
    normal = np.array(normal, dtype=float)
    normal /= np.linalg.norm(normal)
    up = np.array([0., 1., 0.]) if abs(normal[2]) > .98 else np.array([0., 0., 1.])
    right = np.cross(up, normal)
    right /= np.linalg.norm(right)
    up = np.cross(normal, right)
    return np.column_stack([x @ right, x @ up])


def mask(uv, tri, size=480):
    out = np.zeros((size, size), dtype=bool)
    for p in uv[tri]:
        mn = np.maximum(np.floor(p.min(0)).astype(int), 0)
        mx = np.minimum(np.ceil(p.max(0)).astype(int), size - 1)
        if np.any(mx < mn):
            continue
        yy, xx = np.ogrid[mn[1]:mx[1] + 1, mn[0]:mx[0] + 1]
        signs = []
        for a, b in zip(p, np.roll(p, -1, axis=0)):
            signs.append((b[0] - a[0]) * (yy + .5 - a[1]) - (b[1] - a[1]) * (xx + .5 - a[0]))
        out[mn[1]:mx[1] + 1, mn[0]:mx[0] +
            1] |= np.logical_or(np.all(np.array(signs) >= 0, axis=0), np.all(np.array(signs) <= 0, axis=0))
    return out


def add_mesh(name, surface, color):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(surface[0].tolist(), [], surface[1].tolist())
    mesh.update()
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(ob)
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*color, 1)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get('Principled BSDF')
    shader.inputs['Base Color'].default_value = (*color, 1)
    shader.inputs['Roughness'].default_value = .77
    mesh.materials.append(mat)
    for p in mesh.polygons:
        p.use_smooth = True
    mesh.normals_split_custom_set(surface[2].reshape(-1, 3).tolist())
    return ob


def run(o):
    report = json.loads(o.build.read_text(encoding='utf8'))
    name = report['source']['model']
    folder = o.build.parent.resolve()
    o.images.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.open_mainfile(filepath=str(folder / (name + '-guides.blend')), use_scripts=False)
    original = joined([source_surface(bpy.data.objects[key], report['sourceMaterial'], shading=True)
                      for key in report['guideMeshes']])
    before = set(bpy.context.scene.objects)
    bpy.ops.import_scene.gltf(filepath=str(o.part.resolve() if o.part else folder / (name + '-hair.glb')))
    imported = [obj for obj in bpy.context.scene.objects if obj not in before and obj.type == 'MESH']
    mount = Vector(report['mountBlenderMetres'])
    for obj in imported:
        obj.location += mount
        obj.hide_render = True
    bpy.context.view_layer.update()
    actual = joined([source_surface(obj, shading=True) for obj in imported])
    source_bounds = [original[0].min(0), original[0].max(0)]
    output = {}
    for label, direction in [('front', (0, -1, 0)), ('quarter', (.65, -.79, 0)), ('profile', (1, 0, 0)), ('top', (0, 0, 1))]:
        ref, new = project(original[0], direction), project(actual[0], direction)
        lower = ref.min(0)
        span = np.ptp(ref, axis=0).max()
        a = mask((ref - lower) * 456 / span + 12, original[1])
        b = mask((new - lower) * 456 / span + 12, actual[1])
        overlap = np.count_nonzero(a & b)
        output[label] = {"iou": round(overlap / np.count_nonzero(a | b), 4),
                         "sourceCoverage": round(overlap / a.sum(), 4)}
    output['sourceToRebuiltMm'] = surface_distances(original, actual)
    output['rebuiltToSourceMm'] = surface_distances(actual, original)
    (o.report or folder / (name + '-silhouettes.json')).write_text(json.dumps(output, indent=2))
    print(name, 'SILHOUETTES', output, flush=True)
    generated = next(ob for ob in before if ob.get('polygonHairResult'))
    generated.hide_render = True
    if o.face:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.import_scene.gltf(filepath=str(o.face.resolve()))
    for obj in bpy.context.scene.objects:
        if obj.name.startswith('Icosphere') and obj.type == 'MESH' and not obj.data.materials:
            obj.hide_render = True
    # Blender's ray tracer normally shades both sides of glTF eye covers and
    # inverted outline shells. Respect the source material's single-sided flag.
    for mat in bpy.data.materials:
        if not mat.use_nodes or not mat.use_backface_culling:
            continue
        tree = mat.node_tree
        output_node = next((n for n in tree.nodes if n.type == 'OUTPUT_MATERIAL' and n.is_active_output), None)
        if not output_node or not output_node.inputs['Surface'].links:
            continue
        previous = output_node.inputs['Surface'].links[0].from_socket
        mix = tree.nodes.new('ShaderNodeMixShader')
        geo = tree.nodes.new('ShaderNodeNewGeometry')
        trans = tree.nodes.new('ShaderNodeBsdfTransparent')
        tree.links.new(geo.outputs['Backfacing'], mix.inputs[0])
        tree.links.new(previous, mix.inputs[1])
        tree.links.new(trans.outputs[0], mix.inputs[2])
        tree.links.new(mix.outputs[0], output_node.inputs['Surface'])
    color = report['settings']['color']
    source_obj = add_mesh('Reference hair', original, color)
    generated_obj = add_mesh('Reconstructed hair', actual, color)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 10
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 4
    scene.view_settings.view_transform = 'Standard'
    scene.render.film_transparent = True
    scene.render.image_settings.color_mode = 'RGBA'
    scene.render.resolution_x = scene.render.resolution_y = 400
    scene.render.resolution_percentage = 100
    world = bpy.data.worlds.new('Fill')
    world.use_nodes = True
    scene.world = world
    world.node_tree.nodes.get('Background').inputs[0].default_value = (.72, .74, .77, 1)
    world.node_tree.nodes.get('Background').inputs[1].default_value = .38
    anchor = Vector(report['mountBlenderMetres'])
    target = anchor + Vector((0, 0, .095))
    for key, pos, power, size in [('Key', (-.62, -.90, .80), 24, .60), ('Fill', (.54, -.57, .18), 9, .8), ('Edge', (.34, .55, .73), 22, .54)]:
        light = bpy.data.lights.new(key, 'AREA')
        light.energy = power
        light.shape = 'DISK'
        light.size = size
        ob = bpy.data.objects.new(key, light)
        scene.collection.objects.link(ob)
        ob.location = target + Vector(pos)
        ob.rotation_euler = (target - ob.location).to_track_quat('-Z', 'Y').to_euler()
    camera = bpy.data.cameras.new('Matched orthographic')
    camera.type = 'ORTHO'
    cam = bpy.data.objects.new('Camera', camera)
    scene.collection.objects.link(cam)
    scene.camera = cam
    full_center = Vector((source_bounds[0] + source_bounds[1]) * .5)
    for label, direction, center, scale in [('front', (0, -1, .025), target, .46),
                                            ('quarter', (.64, -.80, .035), target, .46),
                                            ('profile', (1, 0, .04), target, .46),
                                            ('full', (.45, -.90, .04), full_center, max(np.ptp(original[0], axis=0)) * 1.13)]:
        cam.location = center + Vector(direction).normalized() * 3
        cam.rotation_euler = (center - cam.location).to_track_quat('-Z', 'Y').to_euler()
        camera.ortho_scale = scale
        for kind in ('source', 'rebuilt'):
            source_obj.hide_render = kind != 'source'
            generated_obj.hide_render = kind != 'rebuilt'
            scene.render.filepath = str(o.images.resolve() / (name + '-' + label + '-' + kind + '.png'))
            bpy.ops.render.render(write_still=True)


if __name__ == '__main__':
    run(parse_args())
