"""Dump source cages, color attributes, materials and rest rigs; run with autoexec disabled."""
import bpy, json, os, sys
from pathlib import Path
from mathutils import Vector

root = Path(__file__).resolve().parents[2]
out = root / '.cache/amarillo/source.json'
objects = ['Body Top','Body Bottom','Eyes_Rigged','Eyebrows','Eyelashes','Mouth_GameReady','Hair Main','Hair Bun','Hair Rigged','Leotard Reddit-Safe','Skirt','Tights','Boots_ThighHighs','Gloves']
slots = {'Body Top':('body','Skin'),'Body Bottom':('body','Skin'),'Eyes_Rigged':('head','Iris'),'Eyebrows':('head','Brows'),'Eyelashes':('head','Lashes'),'Mouth_GameReady':('head','Mouth'),'Hair Main':('hair','Hair'),'Hair Bun':('hair','Hair'),'Hair Rigged':('hair','Hair'),'Leotard Reddit-Safe':('garment','Top'),'Skirt':('garment','Pants'),'Tights':('garment','Pants'),'Boots_ThighHighs':('garment','Shoes'),'Gloves':('garment','Gloves')}
def arr(v): return [round(float(x),7) for x in v]
def matrix(m): return [arr(row) for row in m]
def prop(v):
 try:
  if isinstance(v,(int,float,bool,str)): return v
  return arr(v)
 except: return None
result={'schema':'amarillo-source-v1','coordinates':'Blender world XYZ, meters, matrices row-major; vertex and morph positions local to object','objects':{},'rigs':{},'materials':{},'surfaceHints':{n:{'partSlot':s[0],'surface':s[1]} for n,s in slots.items()},'warning':'Surface hints are object-level; eye primitives require material-based mapping. Procedural shader nodes require baking or approximation.'}
for name in objects:
 o=bpy.data.objects[name]; m=o.data
 colors={}
 for a in m.color_attributes:
  colors[a.name]={'domain':a.domain,'type':a.data_type,'linear':[arr(x.color) for x in a.data], 'srgb':[arr(x.color_srgb) for x in a.data]}
 attrs={'matrixWorld':matrix(o.matrix_world),'parent':o.parent.name if o.parent else None,'vertices':[arr(v.co) for v in m.vertices], 'loops':[l.vertex_index for l in m.loops], 'polygons':[{'loopStart':p.loop_start,'loopTotal':p.loop_total,'materialIndex':p.material_index} for p in m.polygons], 'uvLayers':{u.name:[arr(x.uv) for x in u.data] for u in m.uv_layers},'colors':colors,'materials':[x.name if x else None for x in m.materials], 'vertexGroups':[g.name for g in o.vertex_groups], 'weights':[[[g.group,round(g.weight,7)] for g in v.groups] for v in m.vertices], 'shapes':{},'modifiers':[{'name':a.name,'type':a.type,'object':a.object.name if a.type=='ARMATURE' and a.object else None} for a in o.modifiers]}
 if m.shape_keys:
  for k in m.shape_keys.key_blocks: attrs['shapes'][k.name]={'value':k.value,'relativeKey':k.relative_key.name if k.relative_key else None,'positions':[arr(x.co) for x in k.data]}
 result['objects'][name]=attrs
 for material in m.materials:
  if not material or material.name in result['materials']: continue
  info={'diffuseColor':arr(material.diffuse_color),'nodes':[]}
  if material.node_tree:
   for node in material.node_tree.nodes:
    data={'name':node.name,'type':node.type,'inputs':{s.name:prop(s.default_value) for s in node.inputs if hasattr(s,'default_value') and not s.is_linked}}
    if node.type=='VALTORGB': data['ramp']=[{'position':e.position,'color':arr(e.color)} for e in node.color_ramp.elements]
    if node.type=='TEX_IMAGE' and node.image: data['image']={'name':node.image.name,'filepath':node.image.filepath,'packed':bool(node.image.packed_file)}
    info['nodes'].append(data)
  result['materials'][material.name]=info
for o in bpy.data.objects:
 if o.type!='ARMATURE': continue
 result['rigs'][o.name]={'matrixWorld':matrix(o.matrix_world),'bones':{b.name:{'parent':b.parent.name if b.parent else None,'deform':b.use_deform,'headWorld':arr(o.matrix_world @ b.head_local),'tailWorld':arr(o.matrix_world @ b.tail_local),'matrixLocal':matrix(b.matrix_local)} for b in o.data.bones}}
# Evaluated cage: preserve enabled mirrors and their UV/color/group swaps. Other
# geometry-changing modifiers are deliberately disabled; no rig deformation.
# Matrices are captured from the author's displayed pose, not assumed rest.
for name in objects:
 o=bpy.data.objects[name]
 entry=result['objects'][name]
 entry['parentType']=o.parent_type
 entry['parentBone']=o.parent_bone
 entry['constraints']=[{'name':c.name,'type':c.type,'target':c.target.name if hasattr(c,'target') and c.target else None,'influence':c.influence} for c in o.constraints]
 entry['modifierDetails']=[{'name':m.name,'type':m.type,'enabled':m.show_viewport,'axes':list(m.use_axis) if m.type=='MIRROR' else None,'mirrorObject':m.mirror_object.name if m.type=='MIRROR' and m.mirror_object else None,'useMirrorVertexGroups':m.use_mirror_vertex_groups if m.type=='MIRROR' else None} for m in o.modifiers]
 saved=[(m,m.show_viewport) for m in o.modifiers]
 for m in o.modifiers: m.show_viewport = m.type=='MIRROR' and m.show_viewport
 keys=o.data.shape_keys.key_blocks if o.data.shape_keys else []
 original=[(k,k.value) for k in keys]
 for k,v in original: k.value=0
 bpy.context.view_layer.update()
 def evaluated():
  dg=bpy.context.evaluated_depsgraph_get(); eo=o.evaluated_get(dg); mesh=eo.to_mesh(preserve_all_data_layers=True,depsgraph=dg)
  item={'matrixWorld':matrix(eo.matrix_world),'vertices':[arr(v.co) for v in mesh.vertices], 'loops':[l.vertex_index for l in mesh.loops], 'polygons':[{'loopStart':p.loop_start,'loopTotal':p.loop_total,'materialIndex':p.material_index} for p in mesh.polygons], 'uvLayers':{u.name:[arr(x.uv) for x in u.data] for u in mesh.uv_layers}, 'colors':{a.name:{'domain':a.domain,'type':a.data_type,'linear':[arr(x.color) for x in a.data], 'srgb':[arr(x.color_srgb) for x in a.data]} for a in mesh.color_attributes}, 'weights':[[[g.group,round(g.weight,7)] for g in v.groups] for v in mesh.vertices]}
  eo.to_mesh_clear(); return item
 cage=evaluated(); cage['shapePositions']={}
 for k,v in original:
  if k.name=='Basis': continue
  k.value=1; bpy.context.view_layer.update(); sample=evaluated()
  if len(sample['vertices'])!=len(cage['vertices']): raise RuntimeError('Shape topology changed: '+name+' '+k.name)
  cage['shapePositions'][k.name]=sample['vertices']; k.value=0
 entry['evaluatedMirrorCage']=cage
 for k,v in original: k.value=v
 for m,v in saved: m.show_viewport=v
 bpy.context.view_layer.update()
out.parent.mkdir(parents=True, exist_ok=True)
with out.open('w',encoding='utf8') as f: json.dump(result,f,separators=(',',':'),allow_nan=False)
print('WROTE',out,'objects',len(result['objects']),'rigs',len(result['rigs']),'materials',len(result['materials']),flush=True)
sys.stdout.flush(); sys.stderr.flush(); os._exit(0)

