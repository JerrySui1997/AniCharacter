"""Batch entry point. Run with blender -b --python-exit-code 1 -P build.py -- --help."""
import argparse
import hashlib
import json
from pathlib import Path
import sys

import bpy
import numpy as np
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from polygon_hair import blender_hair as hair


def args():
    p = argparse.ArgumentParser(description="Rebuild hair as new polygon locks from selected model surfaces")
    p.add_argument("--input", type=Path, required=True)
    p.add_argument("--mesh", action="append", required=True, help="Exact Blender object name, repeatable")
    p.add_argument("--material", help="Exact source material name on the selected meshes")
    p.add_argument("--uv", help="Split strands at seams of this UV map and follow its strongest flow axis")
    p.add_argument("--flow", choices=("AUTO", "U", "V", "GEODESIC"), default="AUTO")
    anchor = p.add_mutually_exclusive_group(required=True)
    anchor.add_argument("--head-bone", help="Rest bone whose head is the part mount")
    anchor.add_argument("--anchor", type=float, nargs=3, metavar=("X", "Y", "Z"),
                        help="World mount point in Blender Z-up metres")
    p.add_argument("--output", type=Path, required=True)
    p.add_argument("--name", default="Hair")
    p.add_argument("--author", default="")
    p.add_argument("--source-url", default="")
    p.add_argument("--terms", default="")
    p.add_argument("--scalp", type=float, nargs=3,
                   help="Optional root proximity landmark in Blender world metres")
    p.add_argument("--scalp-mesh", help="Optional head surface for an inner layer of scalp-following locks")
    p.add_argument("--stations", type=int, default=13, choices=range(4, 65), metavar="4..64")
    p.add_argument("--steps", type=int, default=24, choices=range(3, 97), metavar="3..96")
    p.add_argument("--spacing", type=float, default=.018,
                   help="Target longitudinal spacing in metres, zero for fixed steps")
    p.add_argument("--triangle-budget", type=int, default=20000, help="Maximum triangles, zero for unlimited")
    p.add_argument("--sides", type=int, default=8, choices=(4, 6, 8, 12, 16))
    p.add_argument("--profile", choices=("FITTED", "LENS", "RIDGE", "OVAL"), default="FITTED")
    p.add_argument("--color", nargs=3, type=float, default=(.51, .24, .13), help="Linear RGB")
    p.add_argument("--tip-taper", type=float, default=0.)
    p.add_argument("--width-scale", type=float, default=1.)
    p.add_argument("--depth-scale", type=float, default=1.)
    p.add_argument("--twist", type=float, default=0., help="Additional tip roll in degrees")
    return p.parse_args(sys.argv[sys.argv.index("--")+1:])


def build(options):
    model = options.input.resolve()
    name = options.name
    if Path(name).name != name or name in ('.', '..'):
        raise ValueError("Choose a file basename for the style")
    if model.suffix.lower() == '.blend':
        bpy.ops.wm.open_mainfile(filepath=str(model), use_scripts=False)
    elif model.suffix.lower() in ('.glb', '.gltf'):
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.import_scene.gltf(filepath=str(model))
    else:
        raise ValueError("Supply a Blender scene or a glTF/GLB model")
    meshes = [bpy.context.scene.objects.get(key) for key in options.mesh]
    if any(obj is None for obj in meshes):
        raise ValueError("A named guide mesh is missing. Check the Blender Outliner.")
    rigs = [o for o in bpy.context.scene.objects if o.type == 'ARMATURE']
    for rig in rigs:
        rig.data.pose_position = 'REST'
    for obj in meshes:
        if obj.type == 'MESH' and obj.data.shape_keys:
            for key in list(obj.data.shape_keys.key_blocks)[1:]:
                key.value = 0.
    bpy.context.view_layer.update()
    if options.head_bone:
        choices = [o for o in rigs if options.head_bone in o.data.bones]
        if len(choices) != 1:
            raise ValueError("Head bone must exist on exactly one armature")
        rig = choices[0]
        bone = rig.data.bones[options.head_bone]
        anchor = np.array(rig.matrix_world @ bone.head_local, dtype=float)
    else:
        anchor = np.asarray(options.anchor, float)
    parameters = {key: getattr(options, key) for key in ('steps', 'spacing', 'sides', 'profile',
                                                         'color', 'tip_taper', 'width_scale', 'depth_scale', 'twist', 'triangle_budget')}
    curves = []
    skipped = []
    guides_group = hair.collection(name+' · Edit guides')
    result_group = hair.collection(name+' · Generated hair')
    for obj in meshes:
        guides, warnings = hair.trace_mesh(obj, options.material, options.stations,
                                           options.scalp, uv_name=options.uv, flow=options.flow)
        skipped.extend(warnings)
        curves.extend(hair.guide_curve(guide, guides_group, anchor) for guide in guides)
        obj.hide_render = True
        obj.hide_set(True)
    if options.scalp_mesh:
        scalp_mesh = bpy.context.scene.objects.get(options.scalp_mesh)
        if scalp_mesh is None:
            raise ValueError("The selected scalp mesh is missing")
        outer = (hair.source_surface(obj, options.material) for obj in meshes)
        curves.extend(hair.guide_curve(g, guides_group, anchor)
                      for g in hair.crown_underlay(scalp_mesh, anchor, outer_surfaces=outer))
    if not curves:
        raise ValueError("No usable guide mesh islands were found")
    bpy.context.view_layer.update()
    material = hair.hair_material(name+' strand color')
    result, rings = hair.build_result(curves, parameters, result_group, anchor, material, name+' · Locks')
    result['polygonHairSet'] = guides_group.name
    guides_group['resultName'] = result.name
    guides_group['mount'] = anchor.tolist()
    guides_group['settings'] = json.dumps(parameters)
    with model.open('rb') as stream:
        fingerprint = hashlib.file_digest(stream, 'sha256').hexdigest()
    credit = {"model": name, "author": options.author, "url": options.source_url,
              "sourceSha256": fingerprint,
              "terms": options.terms, "changes": "New polygon locks generated from traced mesh guides in neutral pose."}
    guides_group['credit'] = json.dumps(credit)
    for curve in curves:
        curve['polygonHairSet'] = guides_group.name
        curve.hide_set(True)
    root = options.output.resolve()
    root.mkdir(parents=True, exist_ok=True)
    hair.save_part(result, root/(name+'-hair.glb'), credit)
    from polygon_hair.forma import write_forma
    if rings is None:
        rings = hair.guide_lofts(curves, parameters, anchor)
        forma_file = name+'-guide-lofts.forma'
    else:
        forma_file = name+'-hair.forma'
    forma_parts = write_forma(root/forma_file, rings, options.color)
    bpy.ops.object.select_all(action='DESELECT')
    result.select_set(True)
    bpy.context.view_layer.objects.active = result
    for area in bpy.context.screen.areas:
        if area.type == 'VIEW_3D':
            space = area.spaces.active
            space.shading.color_type = 'VERTEX'
            space.overlay.show_overlays = False
            space.region_3d.view_rotation = Vector((0, 1, -.06)).to_track_quat('-Z', 'Y')
            space.region_3d.view_distance = .88
            space.region_3d.view_location = Vector(anchor)+Vector((0, 0, .08))
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(root/(name+'-guides.blend')), compress=True)
    record = {"source": credit, "guideMeshes": options.mesh, "sourceMaterial": options.material, "uv": options.uv, "flow": options.flow, "scalpMesh": options.scalp_mesh,
              "headBone": options.head_bone, "mountBlenderMetres": anchor.tolist(), "settings": parameters,
              "locks": len(curves), "underlayerLocks": sum(c['traceAxis'] == 'scalp' for c in curves), "sourceTrianglesTraced": sum(c['sourceFaces'] for c in curves),
              "resultVertices": len(result.data.vertices), "resultTriangles": sum(len(p.vertices)-2 for p in result.data.polygons),
              "relaxedLocks": result["adjustedLocks"], "skipped": skipped, "formaParts": forma_parts,
              "formaFile": forma_file, "surfaceFitted": bool(result.get('surfaceFit'))}
    (root/(name+'-build.json')).write_text(json.dumps(record, indent=2, ensure_ascii=False), encoding='utf8')
    print('Hair build:', json.dumps(record, ensure_ascii=True))


if __name__ == '__main__':
    build(args())
