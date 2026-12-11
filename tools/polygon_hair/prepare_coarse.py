"""Prepare an isolated, metre-scale coarse hair GLB for curve fitting in Blender.

This separate pass uses only the input surface. It preserves the original file.
"""
import argparse
from pathlib import Path
import sys

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from polygon_hair.blender_hair import source_surface


def unit(rows):
    return rows / np.maximum(np.linalg.norm(rows, axis=-1, keepdims=True), 1e-15)


def vertex_normals(p, faces):
    # Angle weighting reduces the influence of thin, elongated decimator triangles.
    tri = p[faces]
    fn = unit(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]))
    normal = np.zeros_like(p)
    for i in range(3):
        left = unit(tri[:, (i + 1) % 3] - tri[:, i])
        right = unit(tri[:, (i + 2) % 3] - tri[:, i])
        angle = np.arccos(np.clip(np.sum(left * right, axis=1), -1, 1))
        np.add.at(normal, faces[:, i], fn * angle[:, None])
    return unit(normal), fn


def prepare(p, triangles):
    _, first, remap = np.unique(np.rint(p * 1e7).astype(np.int64), axis=0, return_index=True, return_inverse=True)
    p, f = p[first].copy(), remap.ravel()[triangles]
    _, keep = np.unique(np.sort(f, axis=1), axis=0, return_index=True)
    f = f[np.sort(keep)]
    area2 = np.linalg.norm(np.cross(p[f[:, 1]] - p[f[:, 0]], p[f[:, 2]] - p[f[:, 0]]), axis=1)
    f = f[area2 > 1e-13]
    edges, inv, counts = np.unique(np.sort(f[:, [0, 1, 1, 2, 2, 0]].reshape(-1, 2), axis=1),
                                   axis=0, return_inverse=True, return_counts=True)
    inv = inv.ravel()
    order = np.argsort(inv, kind="stable")
    start = np.r_[0, np.cumsum(counts)[:-1]]
    normals, fn = vertex_normals(p, f)
    two = np.flatnonzero(counts == 2)
    sharp = counts != 2
    sharp[two] = np.sum(fn[order[start[two]] // 3] * fn[order[start[two] + 1] // 3], axis=1) < np.cos(np.radians(58))
    fixed = np.zeros(len(p), bool)
    fixed[edges[sharp].ravel()] = True
    # Paired forward and reverse normal-direction passes reduce noise with
    # less loss of volume than repeated positive Laplacian smoothing.
    a, b = np.concatenate([edges, edges[:, ::-1]]).T
    for gain in (.64, -.50, .64, -.50):
        normals, _ = vertex_normals(p, f)
        delta = p[b] - p[a]
        length = np.linalg.norm(delta, axis=1)
        height = np.sum(delta * normals[a], axis=1)
        weight = (np.maximum(0, np.sum(normals[a] * normals[b], axis=1))**2 *
                np.exp(-.5 * (height / .0032)**2) / np.maximum(.001, length))
        total = np.bincount(a, weights=weight, minlength=len(p))
        move = np.bincount(a, weights=weight * height, minlength=len(p)) / np.maximum(total, 1e-12)
        move[fixed] = 0
        p += normals * (np.clip(move, -.0018, .0018) * gain)[:, None]
    normals, _ = vertex_normals(p, f)
    a, b = edges.T
    mid = (p[a] + p[b]) * .5
    left = np.sum((mid - p[a]) * normals[a], axis=1)
    right = np.sum((mid - p[b]) * normals[b], axis=1)
    correction = -.38 * (normals[a] * left[:, None] + normals[b] * right[:, None])
    correction[sharp] = 0.
    # Curved interpolation follows each smooth boundary between its anchored
    # vertices. Distinct tip corners and junctions retain their direction.
    neighbors = [[] for _ in p]
    for u, v in edges[sharp]:
        neighbors[u].append(v)
        neighbors[v].append(u)
    for i in np.flatnonzero(sharp):
        u, v = edges[i]
        segment = unit(p[v] - p[u])
        t0, t1 = segment, segment
        if len(neighbors[u]) == 2:
            other = next(w for w in neighbors[u] if w != v)
            incoming = unit(p[u] - p[other])
            if incoming @ segment > .30:
                t0 = unit(incoming + segment)
        if len(neighbors[v]) == 2:
            other = next(w for w in neighbors[v] if w != u)
            outgoing = unit(p[other] - p[v])
            if outgoing @ segment > .30:
                t1 = unit(outgoing + segment)
        correction[i] = (t0 - t1) * np.linalg.norm(p[v] - p[u]) / 8
    max_move = np.minimum(.0025, .13 * np.linalg.norm(p[b] - p[a], axis=1))
    correction *= np.minimum(1., max_move / np.maximum(np.linalg.norm(correction, axis=1), 1e-15))[:, None]
    uv, vw, wu = (inv.reshape(-1, 3) + len(p)).T
    u, v, w = f.T
    out = np.concatenate([np.column_stack(s) for s in ((u, uv, wu), (uv, v, vw), (wu, vw, w), (uv, vw, wu))])
    return np.concatenate([p, mid + correction]), out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    if args.input.resolve() == args.output.resolve():
        raise ValueError("Choose a separate output file for the prepared guide")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(args.input.resolve()))
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if not meshes:
        raise ValueError("The input contains no hair meshes")
    surfaces = [source_surface(o) for o in meshes]
    for ob in meshes:
        bpy.data.objects.remove(ob, do_unlink=True)
    points = []
    faces = []
    offset = 0
    for p, f in surfaces:
        corrected, triangles = prepare(p, np.asarray(f, int))
        points.append(corrected)
        faces.append(triangles + offset)
        offset += len(corrected)
    mesh = bpy.data.meshes.new("Prepared guide surface")
    mesh.from_pydata(np.concatenate(points).tolist(), [], np.concatenate(faces).tolist())
    mesh.update()
    if mesh.validate(verbose=True):
        raise ValueError("A repaired guide has invalid mesh topology")
    mesh.polygons.foreach_set("use_smooth", np.ones(len(mesh.polygons), bool))
    mesh.set_sharp_from_angle(angle=np.radians(58.))
    obj = bpy.data.objects.new("Wig", mesh)
    bpy.context.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    material = bpy.data.materials.new("Hair")
    material.diffuse_color = (.28, .34, .46, 1.)
    mesh.materials.append(material)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=str(args.output.resolve()), export_format="GLB", use_selection=True,
                              export_animations=False)
    print("Prepared guide triangles", len(mesh.polygons))


if __name__ == "__main__":
    main()
