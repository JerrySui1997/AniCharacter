"""AniCharacter Polygon Hair. Install this folder as a Blender legacy add-on."""
from .forma import write_forma
from . import blender_hair as hair
from . import authoring
from .authoring import flush_preview, queue_preview
from .strand import PRESET_ITEMS
from bpy_extras.io_utils import ExportHelper
from bpy.props import BoolProperty, EnumProperty, FloatProperty, FloatVectorProperty, IntProperty, PointerProperty, StringProperty
import numpy as np
import bpy
import json
bl_info = {
    "name": "AniCharacter Polygon Hair",
    "author": "AniCharacter",
    "version": (0, 4, 0),
    "blender": (4, 2, 0),
    "location": "3D Viewport > Sidebar > AniCharacter",
    "description": "Trace surface guides, edit strand curves and rebuild polygon hair",
    "category": "3D View",
}


def active_set(ctx):
    pinned = ctx.scene.polygon_hair.guide_set
    if pinned:
        return pinned
    obj = ctx.active_object
    if obj:
        group = bpy.data.collections.get(obj.get("polygonHairSet", ""))
        if group:
            return group
        group = next((collection for collection in obj.users_collection if 'mount' in collection), None)
        if group:
            return group
    return next((c for c in ctx.scene.collection.children_recursive if 'mount' in c and 'resultName' in c), None)


def saved_settings(_self, ctx):
    cfg = ctx.scene.polygon_hair
    group = cfg.guide_set
    if group:
        for key, value in json.loads(group.get('settings', '{}')).items():
            if key == "sides":
                value = str(value)
            if hasattr(cfg, key):
                setattr(cfg, key, value)


def mount_position(ctx):
    bone = ctx.scene.polygon_hair.mount_bone
    if not bone:
        return np.array(ctx.scene.cursor.location, dtype=float)
    rigs = [r for r in ctx.scene.objects if r.type == 'ARMATURE' and bone in r.data.bones]
    if len(rigs) != 1:
        raise ValueError("Choose a unique head bone or place the 3D cursor at the hair mount")
    return np.array(rigs[0].matrix_world @ rigs[0].data.bones[bone].head_local, dtype=float)


class PolygonHairSettings(bpy.types.PropertyGroup):
    guide_set: PointerProperty(type=bpy.types.Collection, name="Guide set", update=saved_settings,
                               poll=lambda self, c: 'mount' in c)
    guide_stations: IntProperty(name="Guide points", default=13, min=4, max=64)
    use_material: BoolProperty(name="Active material only", default=True)
    uv_name: StringProperty(name="Flow UV map", description="Optional UV chart seams and flow coordinates")
    mount_bone: StringProperty(
        name="Head bone", description="Rest-pose mount. Leave blank to use the 3D cursor")
    scalp_mesh: PointerProperty(type=bpy.types.Object, name="Underlayer scalp", poll=lambda self, o: o.type == 'MESH',
                                description="Head surface for drawing strands or tracing a fitted inner layer")
    strand_preset: EnumProperty(name='Profile', items=PRESET_ITEMS)
    strand_tab: EnumProperty(items=[(key, key.title(), '') for key in ('root', 'body', 'tip', 'finish')], default='body')
    live_preview: BoolProperty(name='Live preview', default=False, update=queue_preview)
    draw_lift: FloatProperty(name='Scalp clearance (mm)', default=3.5, min=0., max=50.)
    trace_options: BoolProperty(name='Trace from mesh', default=False)
    mesh_options: BoolProperty(name='Set geometry', default=False)
    profile: EnumProperty(name="Section", items=[('FITTED', 'Fit guide surface', 'Remesh traced panels and preserve their borders'),
        ('LENS', 'Lens', 'Curved ribbon section'), ('RIDGE', 'Ridge', 'Angular center ridge'),
        ('OVAL', 'Oval', 'Rounded section')], default='FITTED', update=queue_preview)
    width_scale: FloatProperty(name="Width", default=1, min=.1, max=4, update=queue_preview)
    depth_scale: FloatProperty(name="Thickness", default=1, min=.1, max=4, update=queue_preview)
    twist: FloatProperty(name="Tip twist (degrees)", default=0, min=-360, max=360, update=queue_preview)
    tip_taper: FloatProperty(name="Tip taper", default=0, min=0, max=.98, update=queue_preview)
    steps: IntProperty(name="Max length segments", default=24, min=3, max=96, update=queue_preview)
    triangle_budget: IntProperty(
        name="Triangle budget", description="Maximum triangles across the entire hairstyle, zero for unlimited",
        default=20000, min=0, max=500000, update=queue_preview)
    spacing: FloatProperty(name="Segment length (m)", default=.018, min=.002, max=.08, precision=3, update=queue_preview)
    sides: EnumProperty(name="Section sides", items=[(str(n), str(n), '')
                        for n in (4, 6, 8, 12, 16)], default='8', update=queue_preview)
    color: FloatVectorProperty(name="Hair color", subtype='COLOR', size=3,
                               min=0, max=1, default=(.51, .24, .13), update=queue_preview)

    def parameters(self):
        return dict(profile=self.profile, width_scale=self.width_scale, depth_scale=self.depth_scale,
                    twist=self.twist, tip_taper=self.tip_taper, steps=self.steps, sides=int(self.sides),
                    color=list(self.color), spacing=self.spacing, triangle_budget=self.triangle_budget,
                    live_preview=self.live_preview)


def rebuild(ctx, group):
    curves = [o for o in group.objects if o.type == 'CURVE']
    old = bpy.data.objects.get(group.get('resultName', ''))
    if old and not old.get('polygonHairResult'):
        old = None
    dest = old.users_collection[0] if old else hair.collection(group.name + ' output')
    mat = old.data.materials[0] if old and old.data.materials else hair.hair_material('Strand color')
    cfg = ctx.scene.polygon_hair.parameters()
    label = old.name if old else group.name + ' · Locks'
    try:
        obj, _ = hair.build_result(curves, cfg, dest, np.array(group['mount']), mat, label)
    except (ValueError, RuntimeError):
        if not old and not dest.objects:
            bpy.data.collections.remove(dest)
        if not mat.users:
            bpy.data.materials.remove(mat)
        raise
    obj['polygonHairSet'] = group.name
    if old and group.get('strandAuthoring'):
        old_data = old.data
        old.data = obj.data
        for key in ('surfaceFit', 'strandConstruction', 'sharedBorderPairs', 'ringRows', 'ringSides'):
            if key in old and key not in obj:
                del old[key]
        for key, value in obj.items():
            old[key] = value.to_list() if hasattr(value, 'to_list') else value
        bpy.data.objects.remove(obj, do_unlink=True)
        if not old_data.users:
            bpy.data.meshes.remove(old_data)
        obj = old
        old = None
    if old:
        old_data = old.data
        bpy.data.objects.remove(old, do_unlink=True)
        if not old_data.users:
            bpy.data.meshes.remove(old_data)
        obj.name = label
    group['resultName'] = obj.name
    group['settings'] = json.dumps(cfg)
    return obj


class POLYGONHAIR_OT_trace(bpy.types.Operator):
    bl_idname = 'polygon_hair.trace'
    bl_label = "Trace selected hair mesh"
    bl_description = "Trace connected islands from the selected objects, or from selected faces in Edit Mode"
    bl_options = {'REGISTER', 'UNDO'}

    def execute(self, ctx):
        cfg = ctx.scene.polygon_hair
        edit = ctx.mode == 'EDIT_MESH'
        meshes = [o for o in ctx.selected_objects if o.type == 'MESH']
        try:
            if not meshes:
                raise ValueError("Select a guide mesh or its faces")
            anchor = mount_position(ctx)
            data = []
            skipped = []
            outer = []
            for obj in meshes:
                mat = obj.active_material.name if cfg.use_material and obj.active_material else None
                traced, ignored = hair.trace_mesh(obj, mat, cfg.guide_stations,
                                                  selected=edit, uv_name=cfg.uv_name or None)
                data.extend(traced)
                skipped.extend(ignored)
                if cfg.scalp_mesh:
                    outer.append(hair.source_surface(obj, mat, selected=edit))
            if not data:
                raise ValueError("The selected faces contain no traceable hair strips")
            if cfg.scalp_mesh:
                data.extend(hair.crown_underlay(cfg.scalp_mesh, anchor, outer_surfaces=outer))
            if edit:
                bpy.ops.object.mode_set(mode='OBJECT')
            group = hair.collection(meshes[0].name + ' · Guides')
            group['mount'] = anchor.tolist()
            group['settings'] = json.dumps(cfg.parameters())
            guides = [hair.guide_curve(g, group, anchor) for g in data]
            for guide in guides:
                guide['polygonHairSet'] = group.name
            cfg.guide_set = group
            ctx.view_layer.update()
            try:
                rebuild(ctx, group)
            except (ValueError, RuntimeError) as error:
                # Keep the traced curves available for edits or a larger budget.
                self.report({'WARNING'}, f"Created {len(guides)} editable guides. {error}")
                return {'FINISHED'}
            self.report({'INFO'}, f"{len(guides)} guides traced, {len(skipped)} small or invalid patches skipped")
            return {'FINISHED'}
        except (ValueError, RuntimeError) as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}


class POLYGONHAIR_OT_guides(bpy.types.Operator):
    bl_idname = 'polygon_hair.show_guides'
    bl_label = "Select guides"
    bl_options = {'REGISTER', 'UNDO'}

    def execute(self, ctx):
        group = active_set(ctx)
        if not group:
            return {'CANCELLED'}
        if ctx.mode != 'OBJECT':
            bpy.ops.object.mode_set(mode='OBJECT')
        bpy.ops.object.select_all(action='DESELECT')
        curves = [o for o in group.objects if o.type == 'CURVE']
        for guide in curves:
            guide.hide_set(False)
            guide.show_in_front = True
            guide.select_set(True)
        if curves:
            ctx.view_layer.objects.active = curves[0]
        if ctx.space_data and ctx.space_data.type == 'VIEW_3D':
            ctx.space_data.overlay.show_overlays = True
        return {'FINISHED'}


class POLYGONHAIR_OT_add(bpy.types.Operator):
    bl_idname = 'polygon_hair.add_curves'
    bl_label = "Add selected curves"
    bl_options = {'REGISTER', 'UNDO'}

    def execute(self, ctx):
        group = active_set(ctx)
        chosen = [o for o in ctx.selected_objects if o.type == 'CURVE' and not o.get('polygonHairSet')]
        if not chosen or not group:
            self.report({'ERROR'}, "Select a new poly or Bézier curve and an existing guide set")
            return {'CANCELLED'}
        try:
            for obj in chosen:
                hair.read_curve(obj)
        except ValueError as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}
        for obj in chosen:
            if obj.name not in group.objects:
                group.objects.link(obj)
            obj['polygonHairGuide'] = True
            obj['polygonHairSet'] = group.name
            obj.hide_render = True
        return {'FINISHED'}


class POLYGONHAIR_OT_rebuild(bpy.types.Operator):
    bl_idname = 'polygon_hair.rebuild'
    bl_label = "Rebuild hair"
    bl_options = {'REGISTER', 'UNDO'}

    def execute(self, ctx):
        group = active_set(ctx)
        if not group:
            return {'CANCELLED'}
        try:
            if ctx.mode != 'OBJECT':
                bpy.ops.object.mode_set(mode='OBJECT')
            if group.get('strandAuthoring'):
                ctx.view_layer.update()
                authoring.refresh(ctx, group)
                return {'FINISHED'}
            result = rebuild(ctx, group)
            bpy.ops.object.select_all(action='DESELECT')
            for curve in group.objects:
                if curve.get('polygonHairGuide'):
                    curve.hide_set(True)
            result.select_set(True)
            ctx.view_layer.objects.active = result
            return {'FINISHED'}
        except (ValueError, RuntimeError) as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}


def current_result(ctx):
    group = active_set(ctx)
    obj = bpy.data.objects.get(group.get('resultName', '')) if group else None
    if obj is None or not obj.get('polygonHairResult'):
        raise ValueError("Rebuild the guide set before exporting")
    if group.get('strandAuthoring'):
        if ctx.mode != 'OBJECT':
            raise ValueError("Leave Edit Mode to export the current curves")
        ctx.view_layer.update()
        obj = authoring.refresh(ctx, group)
    return group, obj


class POLYGONHAIR_OT_glb(bpy.types.Operator, ExportHelper):
    bl_idname = 'polygon_hair.export_glb'
    bl_label = "Export hair part"
    filename_ext = ".glb"
    filter_glob: StringProperty(default="*.glb", options={'HIDDEN'})

    def execute(self, ctx):
        try:
            group, obj = current_result(ctx)
            hair.save_part(obj, bpy.path.ensure_ext(self.filepath, '.glb'),
                           json.loads(group.get('credit', '{}')))
            return {'FINISHED'}
        except (ValueError, RuntimeError, OSError) as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}


class POLYGONHAIR_OT_forma(bpy.types.Operator, ExportHelper):
    bl_idname = 'polygon_hair.export_forma'
    bl_label = "Export Forma lofts"
    filename_ext = ".forma"
    filter_glob: StringProperty(default="*.forma", options={'HIDDEN'})

    def execute(self, ctx):
        try:
            group, obj = current_result(ctx)
            if obj.get('surfaceFit'):
                settings = json.loads(group['settings'])
                curves = [o for o in group.objects if o.type == 'CURVE']
                rings = hair.guide_lofts(curves, settings, np.asarray(group['mount']))
                write_forma(bpy.path.ensure_ext(self.filepath, '.forma'), rings, settings['color'])
                return {'FINISHED'}
            rows, sides = obj['ringRows'], obj['ringSides']
            vertices = np.array([v.co[:] for v in obj.data.vertices])
            if isinstance(rows, int):
                rows = [rows] * obj['strandCount']
            rings = [a.reshape((-1, sides, 3)) for a in np.split(vertices, np.cumsum(rows)[:-1] * sides)]
            names = json.loads(obj['strandNames'])
            write_forma(bpy.path.ensure_ext(self.filepath, '.forma'), zip(
                names, rings), json.loads(group['settings'])['color'])
            return {'FINISHED'}
        except (KeyError, ValueError, RuntimeError, OSError) as error:
            self.report({'ERROR'}, str(error))
            return {'CANCELLED'}


class POLYGONHAIR_PT_panel(bpy.types.Panel):
    bl_label = "Polygon Hair"
    bl_idname = "POLYGONHAIR_PT_studio"
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = 'AniCharacter'

    def draw(self, ctx):
        ui = self.layout
        cfg = ctx.scene.polygon_hair
        group = active_set(ctx)
        row = ui.row(align=True)
        row.prop(cfg, 'guide_set', text='')
        row.operator('polygon_hair.new_set', text='', icon='ADD')
        authoring.draw_panel(ui, ctx, group)
        ui.prop(cfg, 'trace_options', toggle=True)
        if cfg.trace_options:
            box = ui.box()
            for key in ('guide_stations', 'use_material', 'uv_name', 'mount_bone'):
                box.prop(cfg, key)
            box.operator('polygon_hair.trace', icon='CURVE_PATH')
        if not group:
            return
        if not cfg.guide_set:
            ui.operator('polygon_hair.use_settings', text="Edit " + group.name)
            return
        if not any(o.type == 'CURVE' for o in group.objects):
            return
        ui.operator('polygon_hair.show_guides')
        ui.prop(cfg, 'mesh_options', toggle=True)
        if cfg.mesh_options:
            layout = ui.box()
            layout.operator('polygon_hair.add_curves')
            for k in ('profile', 'width_scale', 'depth_scale', 'twist', 'tip_taper',
                      'triangle_budget', 'color', 'spacing', 'steps', 'sides'):
                layout.prop(cfg, k)
        ui.operator('polygon_hair.rebuild', icon='FILE_REFRESH')
        row = ui.row(align=True)
        row.operator('polygon_hair.export_glb', text='Save GLB')
        row.operator('polygon_hair.export_forma', text='Save guide lofts')


class POLYGONHAIR_OT_use(bpy.types.Operator):
    bl_idname = 'polygon_hair.use_settings'
    bl_label = "Edit active guide set"

    def execute(self, ctx):
        ctx.scene.polygon_hair.guide_set = active_set(ctx)
        return {'FINISHED'}


CLASSES = (PolygonHairSettings, POLYGONHAIR_OT_trace, POLYGONHAIR_OT_guides,
           POLYGONHAIR_OT_add, POLYGONHAIR_OT_rebuild, POLYGONHAIR_OT_glb,
           POLYGONHAIR_OT_forma, POLYGONHAIR_OT_use, POLYGONHAIR_PT_panel)


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.Scene.polygon_hair = PointerProperty(type=PolygonHairSettings)
    authoring.register()


def unregister():
    authoring.unregister()
    del bpy.types.Scene.polygon_hair
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
