import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Matrix4, Vector3 } from 'three';
import { GlbWriter, readGlb } from '../../src/import/glb.mjs';
import { readAssetCredits } from '../../src/io/credits.mjs';
import { validatePartBytes } from '../../src/io/parts.mjs';
import { hairResources, worldMatrices } from './glb-hair.mjs';

const root = fileURLToPath(new URL('../../assets/local/polygon-hair/', import.meta.url));
const { values: { carrier, out, profiles } } = parseArgs({ options: {
  carrier:{ type:'string' }, out:{ type:'string' }, profiles:{ type:'string' },
} });
if (!carrier || !out || path.resolve(carrier) === path.resolve(out)) {
  throw Error('Supply separate --carrier and --out GLB paths.');
}
const catalog = [
  ['Glacier High Ponytail', 'Reconstructed styles/Eri', 'Eri high ponytail'],
  ['Silver Sweep Bob', 'Reconstructed styles/Audrey', 'Audrey swept bob'],
  ['Raven Wave Crop', 'Reconstructed styles/Raven Wave Crop', 'Raven Wave Crop'],
  ['Pearl Feather Bob', 'MMD Reconstructions/Gene', 'Gene layered crop', 'Rebuild'],
];
const bare = 'None';
const variantKey = 'KHR_materials_variants';
const carrierBytes = await readFile(carrier);
const { json, binary } = readGlb(carrierBytes);
const standard = json.asset.extras?.aniStandard;
const oldHair = standard?.hair;
if (standard?.version !== 1 || !json.materials?.[oldHair?.hiddenMaterial] || oldHair.thumbnails) {
  throw Error('Use the unmodified Standard Body carrier with the legacy hairstyle catalog.');
}

// Preserve head controls, joints and animation indices while retiring the old hair surfaces.
const meshIndices = new Map();
json.meshes = json.meshes.filter((mesh, index) => {
  const retired = mesh.primitives.filter(primitive => oldHair.styles.includes(primitive.extras?.aniHair?.style));
  if (retired.length && retired.length !== mesh.primitives.length) throw Error('A legacy hairstyle shares a mesh with the carrier.');
  if (retired.length) return false;
  meshIndices.set(index, meshIndices.size);
  return true;
});
for (const node of json.nodes) {
  if (node.mesh === undefined) continue;
  const mesh = meshIndices.get(node.mesh);
  if (mesh !== undefined) node.mesh = mesh;
  else {
    delete node.mesh;
    delete node.skin;
    delete node.weights;
  }
}

const styles = [...catalog.map(([style])=>style), bare];
const hiddenMaterial = oldHair.hiddenMaterial;
const thumbnails = {};
standard.hair = { styles, bare, selected:bare, hiddenMaterial, thumbnails };
json.extensions[variantKey] = { variants:styles.map(name=>({ name:name===bare?'No hair':name })) };
const writer = new GlbWriter(json);
writer.append(binary.subarray(0,json.buffers[0].byteLength));
const nodes = worldMatrices(json);
const head = json.nodes.findIndex(node=>node.name==='DEF-spine.006');
const mount = json.nodes.findIndex(node=>node.name==='Lan/Head');
if (!nodes.has(head) || !nodes.has(mount)) throw Error('The Standard Body head rig is missing.');
// The part is in glTF world axes relative to its head mount. Undo the parent's rest rotation.
const headLocal = nodes.get(head).clone().invert();
const mountPosition = new Vector3().setFromMatrixPosition(nodes.get(mount));
headLocal.multiply(new Matrix4().makeTranslation(...mountPosition));
const parent = json.nodes[head];
parent.children ??= [];

for (const [variant,[style,folder,part,view='Rebuilt GLB']] of catalog.entries()) {
  const [bytes,thumbnail] = await Promise.all([
    readFile(path.join(root,folder,part+'-hair.glb')),
    readFile(path.join(root,folder,'Views',view+' - Three-quarter.png')),
  ]);
  validatePartBytes(bytes,'hair');
  const source = readGlb(bytes);
  const resources = hairResources(source,style,json,writer);
  thumbnails[style] = 'data:image/png;base64,'+thumbnail.toString('base64');
  for (const [index,matrix] of worldMatrices(source.json)) {
    const node = source.json.nodes[index];
    if (node.mesh === undefined) continue;
    const primitives = source.json.meshes[node.mesh].primitives.map(part=>{
      const material = resources.material(part.material);
      return {
        attributes:Object.fromEntries(Object.entries(part.attributes).map(([name,id])=>[name,resources.accessor(id)])),
        ...(part.indices!==undefined && { indices:resources.accessor(part.indices) }),
        ...(part.mode!==undefined && { mode:part.mode }),
        material:hiddenMaterial,
        extras:{ aniHair:{ style, material } },
        extensions:{ [variantKey]:{ mappings:[
          { material, variants:[variant] },
          { material:hiddenMaterial, variants:styles.map((_,i)=>i).filter(i=>i!==variant) },
        ] } },
      };
    });
    const mesh = json.meshes.push({ name:style, primitives })-1;
    parent.children.push(json.nodes.push({ name:style, mesh,
      matrix:headLocal.clone().multiply(matrix).toArray(), extras:{ partSlot:'hair' } })-1);
  }
  json.extensionsUsed = [...new Set([...json.extensionsUsed,...(source.json.extensionsUsed??[])])];
  for (const credit of readAssetCredits(source.json.asset)) {
    if (credit.source?.terms?.startsWith('CC BY 4.0')) credit.source.licenseUrl = 'https://creativecommons.org/licenses/by/4.0/';
    json.asset.extras.partCredits.push(credit);
  }
}
const result = writer.finish();
if (profiles) {
  const sha = bytes=>createHash('sha256').update(bytes).digest('hex');
  const prev = sha(carrierBytes);
  const profile = json.asset.extras.aniBody?.physique?.id;
  const sidecar = await readFile(profiles,'utf8');
  if (JSON.parse(sidecar)[profile]?.sha256 !== prev) throw Error('The physique profile does not match the carrier.');
  await writeFile(profiles,sidecar.replace(prev,sha(result)));
}
await writeFile(out,result);
console.log('Prepared Standard Body with '+catalog.map(([style])=>style).join(', ')+'.');
