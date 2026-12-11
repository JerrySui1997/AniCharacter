import { Matrix4, Quaternion, Vector3 } from 'three';

export function worldMatrices(json) {
  const transforms = new Map();
  function visit(index, parent) {
    const node = json.nodes[index];
    const local = node.matrix ? new Matrix4().fromArray(node.matrix) : new Matrix4().compose(
      new Vector3().fromArray(node.translation ?? [0,0,0]),
      new Quaternion().fromArray(node.rotation ?? [0,0,0,1]),
      new Vector3().fromArray(node.scale ?? [1,1,1]));
    const world = new Matrix4().multiplyMatrices(parent, local);
    transforms.set(index, world);
    for (const child of node.children ?? []) visit(child, world);
  }
  for (const root of json.scenes[json.scene ?? 0].nodes) visit(root, new Matrix4());
  return transforms;
}

/** Copy the resources used by a fitted hair primitive into the carrier. */
export function hairResources(source, style, out, writer) {
  const input = source.json;
  const seen = new Map();
  function copy(table, index, convert) {
    const key = table+'/'+index;
    if (seen.has(key)) return seen.get(key);
    const value = convert(structuredClone(input[table][index]));
    const dest = (out[table] ??= []).push(value)-1;
    seen.set(key, dest);
    return dest;
  }
  const view = index=>copy('bufferViews',index,v=>{
    if (v.buffer!==0 || v.extensions) throw Error('Hair needs uncompressed, embedded data.');
    const start=v.byteOffset??0;
    return {...v,byteOffset:writer.append(source.binary.subarray(start,start+v.byteLength))};
  });
  const accessor = index=>copy('accessors',index,a=>{
    if(a.bufferView!==undefined)a.bufferView=view(a.bufferView);
    if(a.sparse) {
      a.sparse.indices.bufferView=view(a.sparse.indices.bufferView);
      a.sparse.values.bufferView=view(a.sparse.values.bufferView);
    }
    return a;
  });
  const image = index=>copy('images',index,i=>{
    if(i.bufferView===undefined) throw Error('Embed the hair color map before assembly.');
    i.bufferView=view(i.bufferView); return i;
  });
  const texture = index=>copy('textures',index,t=>{
    t.source=image(t.source);
    if(t.sampler!==undefined)t.sampler=copy('samplers',t.sampler,s=>s);
    return t;
  });
  function remapMaps(object) {
    for(const [key,child] of Object.entries(object)) {
      if(child && typeof child==='object') {
        if(key.endsWith('Texture') && Number.isInteger(child.index)) child.index=texture(child.index);
        else remapMaps(child);
      }
    }
  }
  const material = index=>copy('materials',index,m=>{
    remapMaps(m);m.name=style+' / '+(m.name??'Hair');return m;
  });
  return {accessor,material};
}
