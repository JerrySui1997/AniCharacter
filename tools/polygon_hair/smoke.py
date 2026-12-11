"""Exercise face tracing, artist guides, rebuilding and both exports without a donor asset."""
import json
from pathlib import Path
import struct
import sys
from tempfile import TemporaryDirectory

import bmesh
import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import polygon_hair


def strip_pair():
    points, faces = [], []
    for offset in (0., .12):
        for row in range(6):
            width = .019 - .002 * row
            for side in (-1, 1):
                points.append((offset + width * side, .001 * row**2, .30 - .025 * row))
            if row:
                i = len(points) - 4
                faces.append((i, i+1, i+3, i+2))
    mesh = bpy.data.meshes.new("Two strips")
    mesh.from_pydata(points, [], faces)
    mesh.update()
    obj = bpy.data.objects.new("Two strips", mesh)
    bpy.context.collection.objects.link(obj)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.context.tool_settings.mesh_select_mode = (False, False, True)
    bpy.ops.mesh.select_all(action="DESELECT")
    bm = bmesh.from_edit_mesh(mesh)
    for face in bm.faces:
        face.select_set(face.index < 5)
    bmesh.update_edit_mesh(mesh)


def run():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    polygon_hair.register()
    strip_pair()
    ctx = bpy.context
    cfg = ctx.scene.polygon_hair
    ctx.scene.cursor.location = (.02, -.01, .03)
    cfg.triangle_budget = 550
    assert bpy.ops.polygon_hair.trace() == {"FINISHED"}
    group = cfg.guide_set
    assert len(group.objects) == 1, "The unselected strip must be excluded"
    assert group.objects[0]["sourceFaces"] == 10

    bpy.ops.object.select_all(action="DESELECT")
    bpy.ops.curve.primitive_bezier_curve_add()
    custom = ctx.active_object
    custom.scale = (.03, .02, .04)
    custom.location = (.06, 0., .18)
    assert bpy.ops.polygon_hair.add_curves() == {"FINISHED"}
    assert bpy.ops.polygon_hair.rebuild() == {"FINISHED"}
    generated = bpy.data.objects[group["resultName"]]
    before = np.array([v.co[:] for v in generated.data.vertices])
    assert generated["strandCount"] == 2
    assert bpy.ops.polygon_hair.show_guides() == {"FINISHED"}
    traced = next(curve for curve in group.objects if "sourceFaces" in curve)
    point = traced.data.splines[0].points[4]
    point.co.x += .008
    point.radius *= 1.12
    assert bpy.ops.polygon_hair.rebuild() == {"FINISHED"}
    generated = bpy.data.objects[group["resultName"]]
    after = np.array([v.co[:] for v in generated.data.vertices])
    assert before.shape != after.shape or np.max(np.abs(before - after)) > .001
    generated.data.calc_loop_triangles()
    assert len(generated.data.loop_triangles) <= cfg.triangle_budget
    with TemporaryDirectory() as scratch:
        folder = Path(scratch)
        glb = folder / "part.glb"
        forma = folder / "part.forma"
        assert bpy.ops.polygon_hair.export_glb(filepath=str(glb)) == {"FINISHED"}
        assert bpy.ops.polygon_hair.export_forma(filepath=str(forma)) == {"FINISHED"}
        raw = glb.read_bytes()
        size = struct.unpack_from("<I", raw, 12)[0]
        metadata = json.loads(raw[20:20+size])
        assert metadata["asset"]["extras"]["anicharacterPart"]["slot"] == "hair"
        assert metadata["nodes"][0].get("translation", [0, 0, 0]) == [0, 0, 0]
        assert all(attr in metadata["meshes"][0]["primitives"][0]["attributes"]
                   for attr in ("NORMAL", "TEXCOORD_0", "COLOR_0"))
        assert "loft([" in forma.read_text()
    assert np.allclose(generated.matrix_world.translation, ctx.scene.cursor.location)
    assert bpy.ops.polygon_hair.show_guides() == {'FINISHED'}
    ctx.view_layer.objects.active = custom
    assert bpy.ops.polygon_hair.style_curve(preset='MMD_BLADE') == {'FINISHED'}
    combined = bpy.data.objects[group['resultName']]
    assert custom.ani_strand.enabled and combined.get('surfaceFit') and combined['strandCount'] == 2
    polygon_hair.unregister()
    print("Passed face selection, custom Bezier, mixed fitted/solid locks, triangle budget, mount and both exports.")


def check_authored_strands():
    """Exercise the controls the artist uses in a blank scene."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    polygon_hair.register()
    ctx = bpy.context
    ctx.scene.cursor.location = (.02, -.01, .03)
    assert bpy.ops.polygon_hair.new_strand(preset='FEATHER') == {'FINISHED'}
    first = ctx.active_object
    group = ctx.scene.polygon_hair.guide_set
    assert first.type == 'CURVE' and first.ani_strand.enabled
    assert bpy.ops.polygon_hair.new_strand(preset='WAVE') == {'FINISHED'}
    second = ctx.active_object
    second.location.x += .058
    ctx.view_layer.update()
    assert bpy.ops.polygon_hair.rebuild() == {'FINISHED'}
    result = bpy.data.objects[group['resultName']]
    saved_result = result

    owners = {}
    for poly, strand_id in zip(result.data.polygons, result.data.attributes['strand_id'].data):
        owners.setdefault(strand_id.value, set()).update(poly.vertices)
    names = json.loads(result['strandNames'])
    authored = list(owners[names.index(first.name)])
    untouched = list(owners[names.index(second.name)])
    before = np.array([tuple(v.co) for v in result.data.vertices])
    paint = np.array([tuple(v.color) for v in result.data.color_attributes['StrandTone'].data])
    assert len(before) == len(authored) + len(untouched)

    first.ani_strand.body_width *= 1.2
    first.ani_strand.body_ridge = -.4
    first.ani_strand.highlight_color = (.12, .45, .70)
    polygon_hair.flush_preview()
    result = bpy.data.objects[group['resultName']]
    assert result == saved_result, 'Preview must keep the result object linked'
    after = np.array([tuple(v.co) for v in result.data.vertices])
    after_paint = np.array([tuple(v.color) for v in result.data.color_attributes['StrandTone'].data])
    assert np.max(np.abs(before[authored] - after[authored])) > .001
    assert np.array_equal(before[untouched], after[untouched])
    assert np.max(np.abs(paint[authored] - after_paint[authored])) > .005
    assert np.array_equal(paint[untouched], after_paint[untouched])
    mesh = bmesh.new()
    mesh.from_mesh(result.data)
    assert all(edge.is_manifold for edge in mesh.edges)
    mesh.free()
    assert 'Strand UV' in result.data.uv_layers
    assert np.allclose(result.matrix_world.translation, (.02, -.01, .03))

    with TemporaryDirectory() as scratch:
        folder = Path(scratch)
        assert bpy.ops.polygon_hair.export_glb(filepath=str(folder / 'authored.glb')) == {'FINISHED'}
        assert bpy.ops.polygon_hair.export_forma(filepath=str(folder / 'authored.forma')) == {'FINISHED'}
        raw = (folder / 'authored.glb').read_bytes()
        size = struct.unpack_from('<I', raw, 12)[0]
        manifest = json.loads(raw[20:20+size])
        assert {'NORMAL', 'TEXCOORD_0', 'COLOR_0'} <= manifest['meshes'][0]['primitives'][0]['attributes'].keys()
        assert 'loft([' in (folder / 'authored.forma').read_text(encoding='utf8')

    # Rebuilding an invalid curve must preserve the previous good mesh.
    points = first.data.splines[0].bezier_points
    points[1].co = points[0].co
    first.data.splines[0].use_cyclic_u = True
    first.ani_strand.body_width *= 1.01
    polygon_hair.flush_preview()
    assert bpy.data.objects[group['resultName']] == result
    assert group.get('previewError')
    try:
        polygon_hair.current_result(ctx)
    except ValueError as error:
        assert 'open root and tip' in str(error)
    else:
        raise AssertionError('Export accepted a stale mesh after an invalid guide edit')
    polygon_hair.unregister()
    print('Passed authored sections, independent editing, live paint, validity, mount and both exports.')


def check_reference_tapers():
    from polygon_hair.geometry import make_rings
    from polygon_hair.fitted import _procedural
    from polygon_hair.strand import preset_values, ridge_column

    p = np.linspace(0., 1., 7)
    guide = dict(points=np.column_stack([p*0, p*0, -.16*p]), width=p*0+.012,
                 depth=p*0+.002, roll=p*0, side=(1, 0, 0), reference_width=.012)
    guide['authored'] = preset_values('MMD_BLADE')
    guide['authored']['taper_profile'] = 'GROZA_FRINGE'
    guide['authored']['tip_roundness'] = 1.1
    rings, t = make_rings(guide, sides=16, steps=40, spacing=0.)
    width = np.ptp(rings[:, :, 0], axis=1)
    assert .23 < np.interp(.90, t, width) / width.max() < .34
    assert t[-1] == 1 and t[-2] > .99
    assert 0 < width[-1] < width[-2] < width[-3]

    guide['authored']['taper_profile'] = 'GLACIER_PONYTAIL'
    fuller, t = make_rings(guide, sides=16, steps=40, spacing=0.)
    width = np.ptp(fuller[:, :, 0], axis=1)
    assert .44 < np.interp(.90, t, width) / width.max() < .56
    settings = dict(steps=40, sides=16, spacing=0., width_scale=1., depth_scale=1.,
                    twist=0., tip_taper=0.)
    verts, triangles, normals, _, t, _ = _procedural(guide, settings)
    crest = np.argmin(abs(t-.42))*16 + ridge_column(16)
    crease_normals = normals[triangles == crest]
    assert np.min(crease_normals @ crease_normals.T) < .94
    guide['authored']['ridge_crease'] = 0.
    _, triangles, normals, _, _, _ = _procedural(guide, settings)
    smooth_normals = normals[triangles == crest]
    assert np.min(smooth_normals @ smooth_normals.T) > .999

    polygon_hair.register()
    assert bpy.ops.polygon_hair.new_set() == {'FINISHED'}
    assert bpy.ops.polygon_hair.new_strand(preset='MMD_BLADE') == {'FINISHED'}
    group = bpy.context.scene.polygon_hair.guide_set
    exported = bpy.data.objects[group['resultName']]
    assert any(edge.use_edge_sharp for edge in exported.data.edges)
    polygon_hair.unregister()
    print('Passed reference tapers, rounded caps and angular crease in both mesh builders.')


if __name__ == "__main__":
    run()
    check_authored_strands()
    check_reference_tapers()
