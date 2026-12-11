"""Native Bézier guide authoring and deferred preview in the 3D viewport."""

import bpy
from bpy.app.handlers import persistent
from bpy.props import BoolProperty, EnumProperty, FloatProperty, FloatVectorProperty
from bpy_extras import view3d_utils
from mathutils import Vector
import numpy as np

from . import blender_hair as hair
from .geometry import path_tangents, transported_axes
from .strand import DEFAULTS, PRESETS, PRESET_ITEMS, SECTIONS, SECTION_FIELDS, TAPER_ITEMS, preset_values, read_settings


_pending = set()
_members = {}


def queue_preview(_self=None, ctx=None):
    from . import active_set
    ctx = bpy.context if ctx is None else ctx
    if not ctx.scene or not hasattr(ctx.scene, 'polygon_hair'):
        return
    group = active_set(ctx)
    if group is None or not group.get('strandAuthoring') or not ctx.scene.polygon_hair.live_preview:
        return
    if not group.get('resultName') and not any(obj.type == 'CURVE' for obj in group.objects):
        return
    _pending.add((ctx.scene.name, group.name))
    if not bpy.app.timers.is_registered(flush_preview):
        bpy.app.timers.register(flush_preview, first_interval=.12)


def refresh(ctx, group):
    from . import rebuild
    _pending.discard((ctx.scene.name, group.name))
    try:
        result = rebuild(ctx, group)
    except (ValueError, RuntimeError) as error:
        group['previewError'] = str(error)
        raise
    if 'previewError' in group:
        del group['previewError']
    return result


def flush_preview():
    from . import active_set
    ctx = bpy.context
    if not ctx.scene or not hasattr(ctx.scene, 'polygon_hair'):
        _pending.clear()
        return None
    group = active_set(ctx)
    key = (ctx.scene.name, group.name) if group else None
    if key not in _pending:
        _pending.clear()
        return None
    if not ctx.scene.polygon_hair.live_preview:
        _pending.discard(key)
        return None
    if ctx.mode != 'OBJECT':
        return .15
    # Update native handles and matrices before evaluating the curve.
    ctx.view_layer.update()
    try:
        refresh(ctx, group)
    except (ValueError, RuntimeError):
        pass
    if ctx.screen:
        for area in ctx.screen.areas:
            if area.type == 'VIEW_3D':
                area.tag_redraw()
    return None


@persistent
def on_geometry_change(scene, depsgraph):
    from . import active_set
    ctx = bpy.context
    if scene != ctx.scene or not scene.polygon_hair.live_preview:
        return
    group = active_set(ctx)
    if not group or not group.get('strandAuthoring'):
        return
    guides = tuple(obj for obj in group.objects if obj.type == 'CURVE')
    members = tuple(obj.as_pointer() for obj in guides)
    key = (scene.name, group.name)
    membership_changed = _members.get(key, members) != members
    _members[key] = members
    changes = {update.id.original for update in depsgraph.updates
               if update.is_updated_transform or update.is_updated_geometry}
    if membership_changed or any(obj in changes or obj.data in changes for obj in guides):
        queue_preview(ctx=ctx)


class PolygonStrandSettings(bpy.types.PropertyGroup):
    enabled: BoolProperty(default=False, options={'HIDDEN'})
    taper_profile: EnumProperty(name='Taper profile', items=TAPER_ITEMS, default='SMOOTH', update=queue_preview)
    tip_roundness: FloatProperty(name='Tip rounding (mm)', description='Length of the soft terminal cap',
                                 min=0., max=8., default=0., update=queue_preview)


for station in SECTIONS:
    for field, label, low, high in (
            ('width', 'Width (mm)', .15, 150.), ('height', 'Crown height (mm)', .08, 50.),
            ('ridge', 'Ridge offset', -.75, .75), ('cup', 'Edge lift (mm)', -40., 40.)):
        key = f'{station}_{field}'
        PolygonStrandSettings.__annotations__[key] = FloatProperty(
            name=label, min=low, max=high, default=DEFAULTS[key], update=queue_preview)

for key, label, low, high, subtype in (
        ('body_position', 'Body position', .12, .88, 'FACTOR'),
        ('hardness', 'Ridge definition', .55, 2.1, 'NONE'),
        ('ridge_crease', 'Ridge crease', 0., 1., 'FACTOR'),
        ('underside', 'Underside thickness', .08, 1., 'FACTOR'),
        ('root_roll', 'Root roll (°)', -180., 180., 'NONE'),
        ('tip_roll', 'Tip roll (°)', -360., 360., 'NONE'),
        ('highlight_position', 'Band position', 0., 1., 'FACTOR'),
        ('highlight_width', 'Band width', .025, .6, 'FACTOR'),
        ('highlight_strength', 'Band strength', 0., 1., 'FACTOR'),
        ('highlight_curve', 'Band curvature', -.3, .3, 'NONE'),
        ('highlight_edge', 'Band sharpness', 0., 1., 'FACTOR')):
    PolygonStrandSettings.__annotations__[key] = FloatProperty(
        name=label, min=low, max=high, subtype=subtype, default=DEFAULTS[key], update=queue_preview)

for key, label in (('root_color', 'Root color'), ('tip_color', 'Tip color'), ('highlight_color', 'Highlight color')):
    PolygonStrandSettings.__annotations__[key] = FloatVectorProperty(
        name=label, size=3, subtype='COLOR', min=0., max=1., default=DEFAULTS[key], update=queue_preview)


def start_set(ctx):
    from . import mount_position
    cfg = ctx.scene.polygon_hair
    anchor = mount_position(ctx)
    group = hair.collection('Authored Hair · Guides')
    group['mount'] = anchor.tolist()
    group['strandAuthoring'] = True
    cfg.guide_set = group
    cfg.profile = 'FITTED'
    cfg.width_scale = cfg.depth_scale = 1.
    cfg.twist = cfg.tip_taper = 0.
    cfg.spacing, cfg.steps, cfg.sides = .005, 48, '16'
    cfg.live_preview = True
    return group


def authoring_set(ctx):
    from . import active_set
    group = active_set(ctx)
    if group is None:
        return start_set(ctx)
    cfg = ctx.scene.polygon_hair
    if cfg.guide_set != group:
        cfg.guide_set = group
    if not group.get('strandAuthoring'):
        group['strandAuthoring'] = True
        cfg.live_preview = True
    return group


def apply_preset(obj, group, key):
    if obj.name not in group.objects:
        group.objects.link(obj)
    obj['polygonHairGuide'] = True
    obj['polygonHairSet'] = group.name
    obj.hide_render = True
    obj.show_in_front = True
    obj.hide_set(False)
    settings = obj.ani_strand
    for field, value in preset_values(key).items():
        setattr(settings, field, value)
    settings.enabled = True


def surface_rolls(points, normals, side):
    """Store the change in surface alignment as ordinary editable curve tilt."""
    tangents = path_tangents(np.asarray(points))
    across = transported_axes(tangents, side)
    up = np.cross(tangents, across)
    normals = np.asarray(normals)
    return np.unwrap(np.arctan2(-np.sum(normals * across, axis=1), np.sum(normals * up, axis=1)))


def create_guide(ctx, key, points, side, normals=None):
    group = authoring_set(ctx)
    name = PRESETS[key][0]
    data = bpy.data.curves.new(name, 'CURVE')
    data.dimensions = '3D'
    spline = data.splines.new('BEZIER')
    spline.bezier_points.add(len(points) - 1)
    tilt = surface_rolls(points, normals, side) if normals is not None else np.zeros(len(points))
    for point, co, roll in zip(spline.bezier_points, points, tilt):
        point.co = co - points[0]
        point.handle_left_type = point.handle_right_type = 'AUTO'
        point.radius = 1.
        point.tilt = float(roll)
    obj = bpy.data.objects.new(name, data)
    obj.location = points[0]
    obj['initialSide'] = list(side)
    apply_preset(obj, group, key)
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    ctx.view_layer.objects.active = obj
    ctx.view_layer.update()
    return obj, group


def finish_guide(operator, ctx, group):
    try:
        refresh(ctx, group)
    except (ValueError, RuntimeError) as error:
        operator.report({'WARNING'}, str(error))
    return {'FINISHED'}


class POLYGONHAIR_OT_new_set(bpy.types.Operator):
    bl_idname = 'polygon_hair.new_set'
    bl_label = "New guide set"
    bl_description = "Start a separate hairstyle at the cursor or head bone"
    bl_options = {'UNDO'}

    @classmethod
    def poll(cls, ctx):
        return ctx.mode == 'OBJECT'

    def execute(self, ctx):
        try:
            start_set(ctx)
        except ValueError as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}
        bpy.ops.object.select_all(action='DESELECT')
        ctx.view_layer.objects.active = None
        return {'FINISHED'}


class POLYGONHAIR_OT_new_strand(bpy.types.Operator):
    bl_idname = 'polygon_hair.new_strand'
    bl_label = "Add strand at cursor"
    bl_description = "Create an editable Bézier guide and its closed strand"
    bl_options = {'REGISTER', 'UNDO'}
    preset: EnumProperty(items=PRESET_ITEMS, default='FEATHER')

    @classmethod
    def poll(cls, ctx):
        return ctx.mode == 'OBJECT'

    def execute(self, ctx):
        origin = ctx.scene.cursor.location
        points = [origin + Vector(co) * .001 for co in PRESETS[self.preset][2]]
        try:
            _, group = create_guide(ctx, self.preset, points, (1., 0., 0.))
        except ValueError as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}
        return finish_guide(self, ctx, group)


class POLYGONHAIR_OT_style_curve(bpy.types.Operator):
    bl_idname = 'polygon_hair.style_curve'
    bl_label = "Apply preset to selected curve"
    bl_description = "Use the profile and finish on the active open curve, keeping its shape"
    bl_options = {'REGISTER', 'UNDO'}
    preset: EnumProperty(items=PRESET_ITEMS, default='FEATHER')

    @classmethod
    def poll(cls, ctx):
        obj = ctx.active_object
        return ctx.mode == 'OBJECT' and obj and obj.type == 'CURVE' and 'fitFaces' not in obj

    def execute(self, ctx):
        from . import active_set
        obj = ctx.active_object
        group = active_set(ctx)
        if obj.get('polygonHairSet') and (not group or obj.name not in group.objects):
            self.report({'ERROR'}, 'Choose this curve’s guide set first')
            return {'CANCELLED'}
        try:
            hair.read_curve(obj)
            group = authoring_set(ctx)
            apply_preset(obj, group, self.preset)
        except ValueError as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}
        return finish_guide(self, ctx, group)


class POLYGONHAIR_OT_draw_strand(bpy.types.Operator):
    bl_idname = 'polygon_hair.draw_strand'
    bl_label = "Draw on scalp"
    bl_description = "Drag from the scalp along the lock’s path. Continue off the surface for a free tip"
    bl_options = {'UNDO'}
    preset: EnumProperty(items=PRESET_ITEMS, default='FEATHER')

    @classmethod
    def poll(cls, ctx):
        return (ctx.mode == 'OBJECT' and ctx.area and ctx.area.type == 'VIEW_3D' and
                ctx.scene.polygon_hair.scalp_mesh is not None)

    def invoke(self, ctx, _event):
        self.region = next(region for region in ctx.area.regions if region.type == 'WINDOW')
        self.view = ctx.space_data.region_3d
        scalp = ctx.scene.polygon_hair.scalp_mesh.evaluated_get(ctx.evaluated_depsgraph_get())
        self.surface = scalp
        self.world = scalp.matrix_world.copy()
        self.local = self.world.inverted_safe()
        self.normal_matrix = self.local.to_3x3().transposed()
        self.lift = ctx.scene.polygon_hair.draw_lift * .001
        self.points = []
        self.normals = []
        self.last_pixel = None
        self.drawing = False
        self.left_surface = False
        ctx.area.header_text_set("Drag from the scalp to draw a strand   |   Esc cancels")
        ctx.window_manager.modal_handler_add(self)
        return {'RUNNING_MODAL'}

    def sample(self, event, force=False):
        pixel = Vector((event.mouse_x - self.region.x, event.mouse_y - self.region.y))
        if self.last_pixel is not None and not force and (pixel - self.last_pixel).length < 14:
            return
        origin = view3d_utils.region_2d_to_origin_3d(self.region, self.view, pixel, clamp=10.)
        direction = view3d_utils.region_2d_to_vector_3d(self.region, self.view, pixel)
        hit, point, normal, _ = self.surface.ray_cast(self.local @ origin, self.local.to_3x3() @ direction)
        if hit and not self.left_surface:
            normal = (self.normal_matrix @ normal).normalized()
            point = self.world @ point + self.lift * normal
        elif self.points:
            self.left_surface = True
            normal = self.normals[-1]
            point = view3d_utils.region_2d_to_location_3d(self.region, self.view, pixel, self.points[-1])
        else:
            return
        if not self.points or (point - self.points[-1]).length >= .0015:
            self.last_pixel = pixel
            self.points.append(point)
            self.normals.append(normal)

    def modal(self, ctx, event):
        if event.type in {'ESC', 'RIGHTMOUSE'}:
            ctx.area.header_text_set(None)
            return {'CANCELLED'}
        if event.type == 'LEFTMOUSE' and event.value == 'PRESS':
            self.sample(event)
            if not self.points:
                self.report({'WARNING'}, 'Start the stroke on the scalp')
            self.drawing = bool(self.points)
        elif event.type == 'MOUSEMOVE' and self.drawing:
            self.sample(event)
        elif event.type == 'LEFTMOUSE' and event.value == 'RELEASE' and self.drawing:
            self.sample(event, force=True)
            ctx.area.header_text_set(None)
            if len(self.points) < 2:
                self.report({'WARNING'}, 'Drag to draw the length of the strand')
                return {'CANCELLED'}
            # Evenly thin dense screen samples before creating Bézier handles.
            last = len(self.points) - 1
            count = min(12, len(self.points))
            indices = [round(i * last / (count - 1)) for i in range(count)]
            points = [self.points[i] for i in indices]
            normals = [self.normals[i] for i in indices]
            tangent = (points[1] - points[0]).normalized()
            side = normals[0].cross(tangent)
            if side.length < .05:
                side = self.view.view_rotation @ Vector((1., 0., 0.))
            try:
                _, group = create_guide(ctx, self.preset, points, side.normalized(), normals)
            except ValueError as error:
                self.report({'ERROR'}, str(error))
                return {'CANCELLED'}
            return finish_guide(self, ctx, group)
        return {'RUNNING_MODAL'}


def draw_panel(ui, ctx, group):
    cfg = ctx.scene.polygon_hair
    box = ui.box()
    box.prop(cfg, 'strand_preset', text='Strand profile')
    for name in ('new_strand', 'style_curve'):
        box.operator(f'polygon_hair.{name}').preset = cfg.strand_preset
    box.prop(cfg, 'scalp_mesh', text='Drawing scalp')
    if cfg.scalp_mesh:
        box.prop(cfg, 'draw_lift')
        box.operator('polygon_hair.draw_strand', icon='GREASEPENCIL').preset = cfg.strand_preset
    if not group or not group.get('strandAuthoring'):
        return
    box.prop(cfg, 'live_preview')
    if group.get('previewError'):
        box.label(text=group['previewError'], icon='ERROR')
    result = bpy.data.objects.get(group.get('resultName', ''))
    if result and result.get('adjustedLocks'):
        box.label(text=f"Fold correction on {result['adjustedLocks']} lock(s)", icon='INFO')
    obj = ctx.active_object
    if not obj or obj.name not in group.objects or not read_settings(obj):
        return
    settings = obj.ani_strand
    author = ui.box()
    author.label(text=obj.name, icon='CURVE_BEZCURVE')
    author.prop(cfg, 'strand_tab', expand=True)
    tab = cfg.strand_tab
    if tab in SECTIONS:
        for field in SECTION_FIELDS:
            author.prop(settings, f'{tab}_{field}')
        if tab == 'body':
            for field in ('body_position', 'hardness', 'ridge_crease', 'underside'):
                author.prop(settings, field)
        else:
            author.prop(settings, tab + '_roll')
        if tab == 'tip':
            author.prop(settings, 'taper_profile')
            author.prop(settings, 'tip_roundness')
    else:
        for field in ('root_color', 'tip_color', 'highlight_color', 'highlight_position',
                      'highlight_width', 'highlight_strength', 'highlight_curve', 'highlight_edge'):
            author.prop(settings, field)


CLASSES = (PolygonStrandSettings, POLYGONHAIR_OT_new_set, POLYGONHAIR_OT_new_strand,
           POLYGONHAIR_OT_style_curve, POLYGONHAIR_OT_draw_strand)


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.Object.ani_strand = bpy.props.PointerProperty(type=PolygonStrandSettings)
    bpy.app.handlers.depsgraph_update_post.append(on_geometry_change)


def unregister():
    bpy.app.handlers.depsgraph_update_post.remove(on_geometry_change)
    if bpy.app.timers.is_registered(flush_preview):
        bpy.app.timers.unregister(flush_preview)
    _pending.clear()
    _members.clear()
    del bpy.types.Object.ani_strand
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
