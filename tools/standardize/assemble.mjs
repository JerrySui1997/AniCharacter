import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Matrix3, Matrix4, Vector3 } from 'three';
import { GlbWriter, readGlb } from '../../src/import/glb.mjs';
import { defaultAppearance, defaultLocks, makeProject } from '../../src/project.mjs';
import { exportRecipe } from '../../src/recipe.mjs';
import { hairResources, worldMatrices } from './glb-hair.mjs';

const library = fileURLToPath(new URL('../../assets/local/standardized/', import.meta.url));
const {values: options} = parseArgs({options:{carrier:{type:'string'},out:{type:'string'}}});
if (Boolean(options.carrier) !== Boolean(options.out)) throw Error('Supply both --carrier and --out for a separate body base.');
const styles = ['Kestern', 'Telimia', 'Kuchencier', 'None'];
const selected = 'Telimia';

function floatData(file, index, width) {
  const a = file.json.accessors[index];
  if (a.componentType !== 5126 || a.sparse || a.bufferView === undefined) throw Error('Expected dense floating-point source geometry.');
  const view = file.json.bufferViews[a.bufferView];
  const data = new DataView(file.binary.buffer, file.binary.byteOffset + (view.byteOffset ?? 0) + (a.byteOffset ?? 0));
  const result = new Float32Array(a.count*width);
  for (let i=0; i<a.count; i++) {
    for (let j=0; j<width; j++) result[i*width+j] = data.getFloat32(i*(view.byteStride ?? width*4)+j*4, true);
  }
  return result;
}

const file = readGlb(await readFile(options.carrier ?? path.join(library,'Character-standard.glb')));
const out = file.json;
const body = out.asset.extras?.aniBody;
if (body?.garments!==0 || !out.nodes.some(n=>n.name===body.meshNode && n.mesh!==undefined && n.skin!==undefined)) {
  throw Error('Prepare the unclothed skinned body carrier before assembling the studio character.');
}
const writer = new GlbWriter(out);
writer.append(file.binary.subarray(0,out.buffers[0].byteLength));
const standard = out.asset.extras.aniStandard;
standard.bodyVariant = 'unclothed';
const baseHair = new Set(['Hair','Hair.001','Hair.002','Ribbon']);
const carrierHead = out.nodes.findIndex(n => n.name === standard.headNode && n.mesh !== undefined);
const headJoint = out.nodes.findIndex(n => n.name === 'DEF-spine.006');
const carrierSkin = out.nodes[carrierHead].skin;
const skin = out.skins[carrierSkin];
const joint = skin.joints.indexOf(headJoint);
if (joint < 0 || joint > 65535) throw Error('Kestern head attachment joint is missing.');
const bind = new Matrix4().fromArray(floatData(file,skin.inverseBindMatrices,16),joint*16);
const toBindSpace = worldMatrices(out).get(headJoint).clone().multiply(bind).invert();
const siblingNodes = out.nodes.find(n => n.children?.includes(carrierHead))?.children ?? out.scenes[out.scene ?? 0].nodes;
if (!siblingNodes.includes(carrierHead)) throw Error('Missing active carrier head node.');
const hiddenMaterial = out.materials.push({name:'Inactive hair',alphaMode:'MASK',alphaCutoff:.5,
  pbrMetallicRoughness:{baseColorFactor:[0,0,0,0],metallicFactor:0,roughnessFactor:1}})-1;
const variants = 'KHR_materials_variants';
out.extensions ??= {};
out.extensions[variants] = {variants:styles.map(name=>({name:name==='None'?'No hair':name+' hair'}))};
out.extensionsUsed = [...new Set([...(out.extensionsUsed ?? []),variants])];
standard.hair = {styles,selected,bare:'None',hiddenMaterial};

function tagHair(primitive,style,material) {
  const variant = styles.indexOf(style);
  primitive.extras = {...primitive.extras,aniHair:{style, material}};
  primitive.material = style===selected ? material : hiddenMaterial;
  primitive.extensions = {...primitive.extensions,[variants]:{mappings:[
    {material,variants:[variant]},
    {material:hiddenMaterial,variants:styles.map((_,i)=>i).filter(i=>i!==variant)},
  ]}};
}
for (const node of out.nodes) {
  if (node.mesh !== undefined && baseHair.has(node.name)) {
    for (const part of out.meshes[node.mesh].primitives) tagHair(part,'Kestern',part.material);
  }
}

function appendAttribute(data,width,componentType,extra={}) {
  return out.accessors.push({bufferView:writer.view(data,34962),componentType,count:data.length/width,type:'VEC'+width,...extra})-1;
}

async function addHair(style) {
  const source = readGlb(await readFile(path.join(library,'hair',style+'.glb')));
  const input = source.json;
  const resources=hairResources(source,style,out,writer);
  const primitives=[];
  const point=new Vector3();
  for(const [id,world] of worldMatrices(input)) {
    const node=input.nodes[id];
    if(node.mesh===undefined)continue;
    if(node.skin!==undefined || input.meshes[node.mesh].weights) throw Error('Fit the hair in its neutral rest pose first.');
    const toLocal = new Matrix4().multiplyMatrices(toBindSpace,world);
    if(toLocal.determinant()<=0) throw Error('Bake mirrored hair transforms before attaching.');
    const normal = new Matrix3().getNormalMatrix(toLocal);
    for(const p of input.meshes[node.mesh].primitives) {
      const primitive={attributes:{},mode:p.mode??4};
      if(p.indices!==undefined)primitive.indices=resources.accessor(p.indices);
      const attrs=primitive.attributes;
      const count=input.accessors[p.attributes.POSITION].count;
      for(const [semantic,index] of Object.entries(p.attributes)) {
        if(semantic.startsWith('WEIGHTS_') || semantic.startsWith('JOINTS_'))continue;
        if(!['POSITION','NORMAL','TANGENT'].includes(semantic)) {attrs[semantic]=resources.accessor(index);continue;}
        const width=semantic==='TANGENT'?4:3;
        const data=floatData(source,index,width),lo=new Vector3(Infinity,Infinity,Infinity),hi=lo.clone().negate();
        for(let i=0; i<count; i++) {
          point.fromArray(data,i*width);
          if(semantic==='POSITION') {
            point.applyMatrix4(toLocal);
            point.set(Math.fround(point.x),Math.fround(point.y),Math.fround(point.z));
            lo.min(point);hi.max(point);
          }
          else if(semantic==='NORMAL') point.applyNormalMatrix(normal);
          else point.transformDirection(toLocal);
          point.toArray(data,i*width);
        }
        attrs[semantic]=appendAttribute(data,width,5126,semantic==='POSITION'?{min:lo.toArray(),max:hi.toArray()}:{});
      }
      const joints=new Uint16Array(count*4),weights=new Uint8Array(count*4);
      for(let i=0; i<count; i++) { joints[i*4]=joint;weights[i*4]=255; }
      attrs.JOINTS_0=appendAttribute(joints,4,5123);
      attrs.WEIGHTS_0=appendAttribute(weights,4,5121,{normalized:true});
      tagHair(primitive,style,resources.material(p.material));
      primitives.push(primitive);
    }
  }
  if(!primitives.length)throw Error('Missing fitted hair surfaces for '+style);
  const name=style+' hairstyle';
  const mesh=out.meshes.push({name,primitives})-1;
  siblingNodes.push(out.nodes.push({name,mesh,skin:carrierSkin,extras:{partSlot:'hair'}})-1);
  out.extensionsUsed=[...new Set([...out.extensionsUsed,...(input.extensionsUsed??[])])];
}
for(const style of ['Telimia','Kuchencier']) await addHair(style);

const credits=out.asset.extras.partCredits;
const credited = new Set(credits?.map(({source})=>source?.name ?? source?.model));
if (!standard.identities.every(name=>credited.has(name))) throw Error('Rebuild the neutral carrier with a source credit for every identity.');
for(const {source} of credits) {
  if(['Telimia','Kuchencier'].includes(source.name??source.model)) source.changes+=' Hair fitted to the shared rig with its original color texture.';
}
standard.usage='Local working character. The model retains the fitted face data and switchable parts. Each source keeps its terms.';
const head=out.meshes[out.nodes[carrierHead].mesh];
const appearance=[...head.weights];
for(const [identity,weight] of [['Telimia',.35],['Kuchencier',.35]]) {
  const index=head.extras.targetNames.indexOf('Identity/'+identity);
  if(index<0)throw Error('Missing working identity '+identity);
  appearance[index]=weight;
}
out.nodes[carrierHead].weights=appearance;
const bytes=writer.finish();
await writeFile(options.out ?? path.join(library,'Studio character.glb'),bytes);

// Store an editable example using every donor; the recipe references the installed character by hash.
if (!options.out) {
  const project=makeProject();
  const sourceId='standard-character';
  project.parts=[{id:sourceId,slot:'character',name:'Standard character',sourceFormat:'glb',data:Buffer.from(bytes).toString('base64')}];
  const appearanceSettings={...defaultAppearance(),base:'imported',characterModel:sourceId,standardHair:'Kuchencier',
    identityWeights:{Mishu:.12,'Cyber Girl':.12,Audrey:.13,Eri:.12,Kuchencier:.13,Lan:.12,Telimia:.13}};
  project.activeId='all-eight';
  project.characters=[{id:project.activeId,name:'All eight faces',appearance:appearanceSettings,seed:0,locks:defaultLocks()}];
  const recipe=await exportRecipe(project,project.activeId);
  await writeFile(path.join(library,'All eight faces.anirecipe'),JSON.stringify(recipe,null,2)+'\n');
  console.log('Assembled eight identities, three hairstyles and the all-eight recipe.');
} else {
  console.log('Assembled '+options.out);
}
