"""Build matched views and an editable two-candidate Blender scene.
Run in Blender background, after both Fitted.glb and body.npz exist.
"""
from pathlib import Path
import bpy, bmesh, numpy as np
from mathutils import Vector
from mathutils.kdtree import KDTree
ROOT=Path.cwd(); BASE=ROOT/'.cache/standardize/groza-p2'; OUT=ROOT/'output'
bpy.ops.wm.read_factory_settings(use_empty=True)
for label,folder,x in [('Original','original',-.8),('Blockout','blockout',.8)]:
    source=BASE/folder
    previous=set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(source/'Fitted.glb'))
    imported=set(bpy.data.objects)-previous
    collection=bpy.data.collections.new(label);bpy.context.scene.collection.children.link(collection)
    for obj in imported:
        for old in list(obj.users_collection):old.objects.unlink(obj)
        collection.objects.link(obj)
    body=next(o for o in imported if o.type=='MESH' and len(o.data.polygons)>1000)
    data=np.load(source/'body.npz'); print(label,'npz keys',data.files,flush=True)
    # Associate original triangle identity using evaluated positions and a KD
    # lookup; never silently write an attribute if correspondence is incomplete.
    ev=body.evaluated_get(bpy.context.evaluated_depsgraph_get())
    actual=np.array([ev.matrix_world@v.co for v in ev.data.vertices]); actual=actual[:,[0,2,1]];actual[:,2]*=-1
    points=data['pos'];tri=data['tri']; origin=data['origin']; tree=KDTree(len(points))
    for i,p in enumerate(points):tree.insert(p,i)
    tree.balance(); found=[tree.find(p) for p in actual]; ids=[a[1] for a in found]
    lookup={tuple(sorted(t)):int(v) for t,v in zip(tri,origin)}
    mapped=[lookup.get(tuple(sorted(ids[i] for i in face.vertices))) for face in body.data.polygons]
    if len(mapped)==len(origin) and all(v is not None for v in mapped):
        attr=body.data.attributes.new('source_face','INT','FACE')
        for i,v in enumerate(mapped):attr.data[i].value=v
        print(label,'mapped',len(mapped),'origin',sum(mapped),'max-distance',max(k[2] for k in found),flush=True)
    else:print(label,'source mapping unmatched',sum(v is None for v in mapped),flush=True)
    bm=bmesh.new(); bm.from_mesh(body.data); before=len(bm.verts); bmesh.ops.remove_doubles(bm,verts=bm.verts,dist=1e-6); print(label,'weld',before,len(bm.verts),'boundary',sum(e.is_boundary for e in bm.edges),'other nonmanifold',sum(not e.is_manifold and not e.is_boundary for e in bm.edges),flush=True); bm.to_mesh(body.data); bm.free(); body.data.update()
    for obj in imported:
        if obj.parent is None:obj.location.x+=x
        if obj.type=='ARMATURE':
            obj.hide_set(True)
            obj.show_in_front=False
        if obj.type=='MESH' and obj!=body:
            obj.hide_set(True)
            obj.hide_render=True
    body.name=label+' body'
    body['source_face legend']='0 = repair or seam, 1 = Tripo P2 surface, 2 = Stylized Woman hands, 3 = Stylized Woman feet'
scene=bpy.context.scene
bpy.ops.object.select_all(action='DESELECT')
for screen in bpy.data.screens:
    for area in screen.areas:
        if area.type=='VIEW_3D':
            view=area.spaces.active
            view.overlay.show_floor=False
            view.overlay.show_axis_x=False
            view.overlay.show_axis_y=False
            view.overlay.show_extras=False
            view.region_3d.view_rotation=Vector((0,-1,0)).to_track_quat('Z','Y')
            view.region_3d.view_distance=3.8
            view.region_3d.view_location=(0,0,.75)
            view.region_3d.view_perspective='ORTHO'
bpy.context.preferences.filepaths.save_version=0
bpy.ops.wm.save_as_mainfile(filepath=str(OUT/'P2 body candidates.blend'))
scene.render.engine='BLENDER_WORKBENCH';scene.display.shading.light='STUDIO';scene.display.shading.color_type='SINGLE';scene.display.shading.single_color=(.72,.72,.72);scene.render.film_transparent=True;scene.render.resolution_x=1400;scene.render.resolution_y=900;scene.render.resolution_percentage=100
bpy.ops.object.camera_add();cam=bpy.context.object;scene.camera=cam;cam.data.type='ORTHO';cam.data.ortho_scale=3.4
for name,loc in [('front',(0,-6,.8)),('profile',(6,0,.8)),('quarter',(4,-6,1.2))]:
 cam.location=loc;cam.rotation_euler=(Vector((0,0,.8))-cam.location).to_track_quat('-Z','Y').to_euler();scene.render.filepath=str(BASE/(name+'.png'));bpy.ops.render.render(write_still=True)
