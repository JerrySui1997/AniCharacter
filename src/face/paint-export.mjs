import { encodeRgbaPng, makeEyePixels } from './eye-paint.mjs';
import { hasEyePaint, paintDefaults, readFacePaint } from './paint-controls.mjs';
import { GlbWriter } from '../import/glb.mjs';
import { dataBytes } from '../import/files.mjs';

/** Restore the stock inputs on a copy of an AniCharacter GLB for editable reimport. */
export function restoreFacePaint({json,binary}) {
  if (json.asset.extras?.aniStandard?.base!=='Kestern') return null;
  const baked=json.asset.extras?.aniFacePaint;
  if (baked?.version!==1) return null;
  try { readFacePaint(baked.settings); } catch { return null; }
  let restored=false;
  for(const mesh of json.meshes) for(const primitive of mesh.primitives) {
    const original=primitive.extras?.aniPaintSource;
    if (!original || !Number.isInteger(original.material) || !json.materials[original.material] ||
        json.materials[original.material].name!==json.materials[primitive.material]?.name) continue;
    if (original.color!==null && (!Number.isInteger(original.color) ||
        json.accessors[original.color]?.count!==json.accessors[primitive.attributes.POSITION]?.count)) continue;
    primitive.material=original.material;
    if(original.color===null)delete primitive.attributes.COLOR_0;
    else primitive.attributes.COLOR_0=original.color;
    delete primitive.extras.aniPaintSource;
    if(!Object.keys(primitive.extras).length)delete primitive.extras;
    restored=true;
  }
  if(!restored)return null;
  const [primary,...tail]=json.buffers;
  const writer=new GlbWriter(json), data=primary.uri?dataBytes(primary.uri):binary;
  writer.append(data.subarray(0,primary.byteLength));
  return writer.finish(tail,primary);
}

/** Bake touched materials and vertex pigment. Use an embedded PNG for the procedural iris. */
export function bakeFacePaint(json,writer,paint,primitives,writeColor) {
  delete json.asset.extras?.aniFacePaint;
  if (!paint?.touched.size) return;
  const authored=paint.values;
  json.asset.extras.aniFacePaint={version:1,settings:authored};
  function bakeTexture(name,pixels,size) {
    const image=(json.images??=[]).push({name,mimeType:'image/png',
      bufferView:writer.view(encodeRgbaPng(pixels,size))})-1;
    const sampler=(json.samplers??=[]).push({magFilter:9729,minFilter:9987,wrapS:33071,wrapT:33071})-1;
    return (json.textures??=[]).push({source:image,sampler})-1;
  }
  let eyeTexture;
  if(hasEyePaint(authored)) {
    const size=512;
    const pixels=makeEyePixels({...paintDefaults,...authored},size);
    eyeTexture=bakeTexture('AniCharacter iris and pupil',pixels,size);
  }
  const skinSize=1024, skinPixels=paint.bakeComplexion(skinSize);
  const skinTexture=skinPixels?bakeTexture('AniCharacter complexion and sclera',skinPixels,skinSize):undefined;
  for(const mesh of paint.touched) {
    const primitive=primitives.get(mesh);
    if(!primitive)continue;
    const source=json.materials[primitive.material];
    const material=structuredClone(source);
    const stockColor=primitive.attributes.COLOR_0??null;
    (primitive.extras??={}).aniPaintSource={material:primitive.material,color:stockColor};
    const {color,opacity,alphaTest}=mesh.material;
    const base=(material.pbrMetallicRoughness??={});
    base.baseColorFactor=[...color.toArray().map(value=>Math.min(1,Math.max(0,value))),opacity];
    if(alphaTest>0) {
      material.alphaMode='MASK';material.alphaCutoff=alphaTest;
    }
    if(material.name==='Eyes'&&eyeTexture!==undefined)base.baseColorTexture={index:eyeTexture};
    if(material.name==='Face'&&skinTexture!==undefined)base.baseColorTexture={index:skinTexture};
    primitive.material=json.materials.push(material)-1;
    const attribute=mesh.geometry.attributes.color;
    if(attribute && (material.name==='EyeBrows'||material.name==='Face')) {
      primitive.attributes.COLOR_0=writeColor(attribute);
    }
  }
}
