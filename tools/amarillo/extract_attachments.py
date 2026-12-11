import bpy,json,os,sys
from pathlib import Path
root=Path(__file__).resolve().parents[2]
names=['Body Top','Eyes_Rigged','Mouth_GameReady','Eyebrows','Eyelashes','Hair Main','Hair Bun','Hair Rigged']
def arr(v): return [round(float(x),7) for x in v]
def mat(m): return [arr(r) for r in m]
result={'schema':'amarillo-evaluated-attachments-v1','description':'Evaluated authored scene pose; local vertex data with matrixWorld. Armatures and active low-cost modifiers enabled, subdivision/multires/geometry nodes disabled. Shapes sampled with other source values intact.','objects':{}}
for name in names:
 o=bpy.data.objects[name]
 saved=[(m,m.show_viewport) for m in o.modifiers]
 for m in o.modifiers:
  if m.type in {'SUBSURF','MULTIRES','NODES'}: m.show_viewport=False
 bpy.context.view_layer.update()
 def sample():
  dg=bpy.context.evaluated_depsgraph_get(); e=o.evaluated_get(dg); m=e.to_mesh(preserve_all_data_layers=True,depsgraph=dg)
  data={'matrixWorld':mat(e.matrix_world),'vertices':[arr(v.co) for v in m.vertices],'worldVertices':[arr(e.matrix_world @ v.co) for v in m.vertices],'loops':[l.vertex_index for l in m.loops],'polygons':[{'loopStart':p.loop_start,'loopTotal':p.loop_total,'materialIndex':p.material_index} for p in m.polygons], 'uvLayers':{u.name:[arr(v.uv) for v in u.data] for u in m.uv_layers},'colors':{a.name:{'domain':a.domain,'type':a.data_type,'linear':[arr(x.color) for x in a.data],'srgb':[arr(x.color_srgb) for x in a.data]} for a in m.color_attributes},'weights':[[[g.group,round(g.weight,7)] for g in v.groups] for v in m.vertices]}
  e.to_mesh_clear();return data
 item=sample(); item['displayWorldVertices']=item['worldVertices']; item['materials']=[m.name if m else None for m in o.data.materials];item['vertexGroups']=[g.name for g in o.vertex_groups];item['shapeSamples']={}
 if o.data.shape_keys:
  animation=o.data.shape_keys.animation_data
  drivers=list(animation.drivers) if animation else []
  savedDrivers=[(d,d.mute) for d in drivers]
  for d in drivers: d.mute=True
  bpy.context.view_layer.update()
  for k in o.data.shape_keys.key_blocks:
   if k.name=='Basis': continue
   old=k.value;k.value=1;bpy.context.scene.frame_set(bpy.context.scene.frame_current);o.data.shape_keys.update_tag();o.update_tag();bpy.context.view_layer.update(); s=sample();k.value=old;o.data.shape_keys.update_tag();o.update_tag();bpy.context.view_layer.update()
   if len(s['vertices'])==len(item['vertices']): item['shapeSamples'][k.name]={'value':old,'worldVertices':s['worldVertices']}
   for d,muted in savedDrivers: d.mute=muted
  bpy.context.view_layer.update()
 item['parent']=o.parent.name if o.parent else None; item['parentType']=o.parent_type; item['parentBone']=o.parent_bone
 result['objects'][name]=item
 for m,v in saved:m.show_viewport=v
 bpy.context.view_layer.update()
out=root/'.cache/amarillo/evaluated-attachments.json'
with out.open('w',encoding='utf8') as f:json.dump(result,f,separators=(',',':'),allow_nan=False)
print('WROTE',out,flush=True);sys.stdout.flush();os._exit(0)




