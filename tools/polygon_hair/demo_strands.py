"""Build the editable strand examples and render them from the actual meshes."""
from pathlib import Path
import sys

import bpy
from mathutils import Quaternion, Vector
from math import sqrt

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import polygon_hair
from polygon_hair.authoring import create_guide


ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / 'assets' / 'local' / 'polygon-hair' / 'Strand Authoring'


def aim(obj, target):
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat('-Z', 'Y').to_euler()


def light(name, position, target, power, size, color):
    data = bpy.data.lights.new(name, 'AREA')
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    obj.location = position
    aim(obj, target)
    data.energy, data.shape, data.size, data.color = power, 'DISK', size, color
    return obj


def frame(camera, target, direction, scale):
    camera.location = Vector(target) + Vector(direction).normalized() * .62
    aim(camera, target)
    camera.data.ortho_scale = scale


def render(scene, name, size):
    scene.render.resolution_x, scene.render.resolution_y = size
    scene.render.filepath = str(FOLDER / (name + '.png'))
    bpy.ops.render.render(write_still=True)


def apply_color(style, colors):
    style.root_color, style.tip_color, style.highlight_color = colors


def profile_samples(ctx):
    colors = [
        ((.025, .045, .099), (.068, .14, .26), (.29, .56, .88)),
        ((.064, .023, .046), (.18, .054, .107), (.65, .27, .51)),
        ((.088, .047, .021), (.23, .115, .040), (.78, .46, .20)),
    ]
    for i, (preset, x, z) in enumerate((
            ('FEATHER', -.155, .083), ('WAVE', -.028, .105), ('ACCENT', .098, .070))):
        ctx.scene.cursor.location = (x, 0., z)
        bpy.ops.polygon_hair.new_strand(preset=preset)
        guide = ctx.active_object
        apply_color(guide.ani_strand, colors[i])
        guide.ani_strand.tip_roll = (17., -16., 32.)[i]
        guide.ani_strand.highlight_width = (.13, .23, .18)[i]
        guide.ani_strand.highlight_edge = (.85, .12, .48)[i]
        guide.ani_strand.highlight_strength = (.82, .62, .70)[i]
    group = ctx.scene.polygon_hair.guide_set
    group.name = 'Strand Profiles · Guides'
    bpy.ops.polygon_hair.rebuild()
    return group


def mannequin():
    mat = bpy.data.materials.new('Warm grey clay')
    mat.diffuse_color = (.21, .24, .28, 1.)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get('Principled BSDF')
    shader.inputs['Base Color'].default_value = mat.diffuse_color
    shader.inputs['Roughness'].default_value = .82
    objects = []
    for name, origin, scale in (
            ('Scalp mannequin', (0, 0, 0), (.073, .075, .101)),
            ('Neck', (0, .011, -.091), (.032, .037, .064)),
            ('Bust', (0, .01, -.151), (.111, .059, .034))):
        bpy.ops.mesh.primitive_uv_sphere_add(segments=64, ring_count=40, location=origin)
        obj = bpy.context.active_object
        obj.name = name
        obj.scale = scale
        if name == 'Scalp mannequin':
            for v in obj.data.vertices:
                if v.co.z < 0:
                    v.co.x *= 1 + v.co.z * .23
        obj.data.materials.append(mat)
        bpy.ops.object.shade_smooth()
        objects.append(obj)
    return objects


def fringe(ctx):
    bpy.ops.polygon_hair.new_set()
    group = ctx.scene.polygon_hair.guide_set
    group.name = 'Midnight Side Sweep · Guides'
    ctx.scene.polygon_hair.spacing = .0035
    navy = ((.024, .034, .071), (.044, .072, .142), (.20, .39, .64))
    violet = ((.041, .033, .070), (.071, .058, .125), (.32, .37, .66))

    def lock(name, recipe, path, width, crown, color, band, roll):
        points = [Vector(co) * .001 for co in path]
        normals = [Vector((p.x / .073**2, p.y / .075**2, p.z / .101**2)).normalized() for p in points]
        side = normals[0].cross((points[1] - points[0]).normalized()).normalized()
        guide, _ = create_guide(ctx, recipe, points, side, normals)
        guide.name = name
        style = guide.ani_strand
        style.root_width = width * .66
        style.body_width, style.body_height = width, crown
        style.body_cup = -crown * .54
        style.body_ridge = -.23 if roll >= 0 else .27
        style.tip_roll = roll
        style.highlight_position = band
        style.highlight_strength = .77 if width > 14 else .49
        style.highlight_width = .13 if roll > 0 else .17
        style.highlight_edge = .74 if width > 14 else .32
        apply_color(style, color)

    # Broad shapes first, with smaller locks layered selectively over them.
    paths = [
        ('Temple underlayer L', 'WAVE', [(-26, -9, 99), (-48, -16, 87), (-66, -23, 69), (-72, -36, 42), (-61, -47, 11)], 23, 5, navy, .54, 18),
        ('Temple underlayer R', 'WAVE', [(2, -4, 103), (30, -10, 97), (57, -22, 76), (71, -29, 46), (72, -24, 17)], 27, 6, navy, .57, -10),
        ('Part sweep', 'FEATHER', [(-30, -9, 104), (-12, -17, 109), (15, -27, 106), (41, -40, 91), (61, -52, 65), (70, -55, 43)], 30, 6.4, navy, .55, -17),
        ('Crown sweep', 'FEATHER', [(-33, -22, 102), (-16, -32, 105), (10, -46, 99), (33, -53, 86), (53, -58, 63), (68, -55, 46)], 29, 5.8, violet, .49, -26),
        ('Long fringe', 'WAVE', [(-35, -31, 97), (-21, -48, 99), (1, -60, 89), (23, -70, 68), (45, -75, 44), (57, -69, 26)], 30, 5.5, navy, .49, 21),
        ('Fringe edge', 'FEATHER', [(-36, -33, 91), (-29, -55, 86), (-12, -71, 69), (9, -82, 56), (29, -86, 37)], 22, 3.9, violet, .55, -19),
        ('Short side sweep', 'FEATHER', [(-34, -23, 100), (-49, -33, 94), (-60, -43, 78), (-61, -59, 48), (-63, -62, 24)], 25, 5.2, violet, .53, 17),
        ('Broken side edge', 'FEATHER', [(-38, -31, 94), (-50, -45, 86), (-52, -61, 69), (-47, -72, 37)], 18, 4.1, navy, .56, -21),
        ('Fine break at part', 'ACCENT', [(-32, -34, 98), (-18, -46, 104), (6, -57, 98), (26, -69, 82), (48, -66, 69)], 8, 2.7, violet, .47, 18),
        ('Fine break at temple', 'ACCENT', [(-44, -35, 98), (-56, -40, 87), (-66, -50, 68), (-71, -55, 53)], 7.5, 2.5, navy, .5, -20),
    ]
    for data in paths:
        lock(*data)
    bpy.ops.polygon_hair.rebuild()
    return group


def run():
    FOLDER.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    polygon_hair.register()
    ctx = bpy.context
    scene = ctx.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 20
    scene.cycles.use_denoising = True
    scene.render.film_transparent = True
    scene.render.image_settings.color_mode = 'RGBA'
    scene.view_settings.view_transform = 'AgX'
    scene.world = bpy.data.worlds.new('Studio')
    scene.world.use_nodes = True
    scene.world.node_tree.nodes.get('Background').inputs[0].default_value = (.62, .72, .90, 1)
    scene.world.node_tree.nodes.get('Background').inputs[1].default_value = .22
    camera = bpy.data.objects.new('Review camera', bpy.data.cameras.new('Review camera'))
    ctx.collection.objects.link(camera)
    scene.camera = camera
    camera.data.type = 'ORTHO'
    camera.data.clip_start = .005
    target = (0, 0, .005)
    light('Key', (-.25, -.36, .33), target, 2.5, .32, (.86, .93, 1))
    light('Fill', (.28, -.08, .15), target, .84, .28, (1, .88, .81))
    light('Rim', (.14, .29, .21), target, 3.6, .24, (.62, .74, 1))

    profiles = profile_samples(ctx)
    samples = bpy.data.objects[profiles['resultName']]
    frame(camera, (-.012, .0, .045), (0, -1, .13), .380)
    render(scene, 'profiles-front', (1260, 568))
    frame(camera, (-.012, .0, .042), (.61, -.78, .26), .343)
    render(scene, 'profiles-angle', (1260, 568))

    for obj in [*profiles.objects, samples]:
        obj.hide_set(True)
        obj.hide_render = True
    scene.cursor.location = (0, 0, 0)
    stand = mannequin()
    scene.polygon_hair.scalp_mesh = stand[0]
    group = fringe(ctx)
    result = bpy.data.objects[group['resultName']]
    for obj in group.objects:
        obj.hide_set(True)
    result.select_set(True)
    ctx.view_layer.objects.active = result
    assert bpy.ops.polygon_hair.export_glb(filepath=str(FOLDER / 'Midnight Side Sweep.glb')) == {'FINISHED'}
    assert bpy.ops.polygon_hair.export_forma(filepath=str(FOLDER / 'Midnight Side Sweep.forma')) == {'FINISHED'}
    frame(camera, (0, -.006, .016), (0, -1, .08), .250)
    render(scene, 'fringe-front', (720, 720))
    frame(camera, (0, -.006, .016), (.63, -.77, .25), .250)
    render(scene, 'fringe-angle', (720, 720))

    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == 'VIEW_3D':
                view = area.spaces.active
                view.region_3d.view_rotation = Quaternion((1., 0., 0.), 1.48)
                view.region_3d.view_distance = .44
                view.region_3d.view_location = (0, -.006, .004)
                view.clip_start = .001
                view.show_region_ui = True
                view.shading.type = 'SOLID'
                view.shading.color_type = 'VERTEX'
                view.overlay.show_floor = False
                view.overlay.show_axis_x = view.overlay.show_axis_y = False
    for obj in scene.objects:
        if obj.type in {'LIGHT', 'CAMERA'}:
            obj.hide_set(True)
    ctx.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(FOLDER / 'Strand Authoring.blend'))
    result.data.calc_loop_triangles()
    print(f"STRAND_DEMO locks={result['strandCount']} triangles={len(result.data.loop_triangles)} "
          f"fold_corrections={result['adjustedLocks']}")


if __name__ == '__main__':
    run()
