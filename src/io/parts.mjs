import { LoadingManager } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GARMENT_JOINTS, validateGarmentSource } from './garment.mjs';
import { readAssetCredits } from './credits.mjs';
import { restorePartFit } from './part-fit.mjs';

export const PART_SLOTS = Object.freeze(['accessory', 'hair', 'head', 'garment', 'character']);

// These extensions load without network dependencies or an extra decoder.
const SUPPORTED_EXTENSIONS = new Set([
  'KHR_materials_anisotropy',
  'KHR_materials_clearcoat',
  'KHR_materials_dispersion',
  'KHR_materials_emissive_strength',
  'KHR_materials_ior',
  'KHR_materials_iridescence',
  'KHR_materials_sheen',
  'KHR_materials_specular',
  'KHR_materials_transmission',
  'KHR_materials_unlit',
  'KHR_materials_volume',
  'KHR_mesh_quantization',
  'KHR_texture_transform',
  'EXT_texture_webp',
]);

const importedMaterials = new WeakSet();

/** Identify artist-authored materials so avatar export can preserve their shaders. */
export function isImportedPartMaterial(material) {
  return importedMaterials.has(material);
}

function bytesToBuffer(bytes) {
  if (bytes instanceof ArrayBuffer) return bytes;
  if (ArrayBuffer.isView(bytes)) {
    if (bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
      return bytes.buffer;
    }
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }
  throw new Error('Choose a binary GLB 2.0 file.');
}

function readManifest(buffer) {
  const view = new DataView(buffer);
  if (buffer.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67 ||
      view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== buffer.byteLength ||
      view.getUint32(16, true) !== 0x4e4f534a) {
    throw new Error('Choose a valid binary GLB 2.0 file.');
  }
  const length = view.getUint32(12, true);
  if (!length || length % 4 || length > buffer.byteLength - 20) {
    throw new Error('The GLB has an invalid JSON chunk.');
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(buffer, 20, length)));
  } catch {
    throw new Error('The GLB has an unreadable JSON manifest.');
  }
}

function validateGarmentManifest(json) {
  if (!json.skins?.length) throw new Error('The garment GLB must be skinned to the canonical avatar rig.');
  for (const skin of json.skins) {
    const names = skin.joints?.map(index => json.nodes?.[index]?.name) ?? [];
    if (!names.length || new Set(names).size !== names.length || names.some(name => !GARMENT_JOINTS.has(name))) {
      throw new Error('The garment skin must use unique, canonical avatar joint names: '+names.filter(name=>!GARMENT_JOINTS.has(name)).join(', '));
    }
    const inverse = json.accessors?.[skin.inverseBindMatrices];
    if (inverse?.type !== 'MAT4' || inverse.componentType !== 5126 || inverse.count !== names.length) {
      throw new Error('The garment GLB needs one inverse bind matrix per joint.');
    }
  }
  for (const { primitives } of json.meshes ?? []) {
    for (const primitive of primitives ?? []) {
      const attributes = primitive.attributes;
      if (attributes?.JOINTS_0 === undefined || attributes.WEIGHTS_0 === undefined ||
          Object.keys(attributes).some(key => /^(JOINTS|WEIGHTS)_[1-9]/.test(key))) {
        throw new Error('Garment geometry must use a single set of four skin influences per vertex.');
      }
      if (primitive.targets?.length) throw new Error('Garment morph targets are unsupported.');
    }
  }
  for (const node of json.nodes ?? []) {
    if (node.mesh !== undefined && !json.skins[node.skin]) {
      throw new Error('Every garment mesh must be bound to the canonical avatar rig.');
    }
  }
}

function validateManifest(json, slot) {
  if (json?.asset?.version !== '2.0') throw new Error('Choose a valid binary GLB 2.0 file.');
  if (slot === 'character') {
    for (const item of [...(json.buffers ?? []), ...(json.images ?? [])]) {
      if (item.uri !== undefined && !/^data:/i.test(item.uri)) throw new Error('Embed model geometry and textures before saving the cast.');
    }
    return;
  }
  if (slot === 'garment') validateGarmentManifest(json);
  else if (json.skins?.length || json.nodes?.some(node => node.skin !== undefined)) {
    throw new Error('This GLB contains skinning. Export a rigid part without an armature for this slot.');
  }
  if (json.animations?.length) {
    throw new Error('This GLB contains animation. Export a static part for this slot.');
  }
  for (const item of [...(json.buffers ?? []), ...(json.images ?? [])]) {
    if (item.uri !== undefined && !/^data:/i.test(item.uri)) {
      throw new Error('Embed all meshes and textures in the GLB before importing.');
    }
  }
  for (const extension of [...(json.extensionsUsed ?? []), ...(json.extensionsRequired ?? [])]) {
    if (!SUPPORTED_EXTENSIONS.has(extension)) {
      throw new Error(`This part uses the unsupported ${extension} extension. Re-export the part using core GLB materials and uncompressed geometry.`);
    }
  }
}

function hasActiveTriangleMesh(json) {
  const pending = [...(json.scenes?.[json.scene ?? 0]?.nodes ?? [])];
  const visited = new Set();
  while (pending.length) {
    const index = pending.pop();
    if (visited.has(index)) continue;
    visited.add(index);
    const node = json.nodes?.[index];
    if (!node) continue;
    for (const child of node.children ?? []) pending.push(child);
    for (const primitive of json.meshes?.[node.mesh]?.primitives ?? []) {
      const vertices = json.accessors?.[primitive.attributes?.POSITION];
      const indices = json.accessors?.[primitive.indices];
      if ([4, 5, 6].includes(primitive.mode ?? 4) && vertices?.count >= 3 && (indices?.count ?? vertices.count) >= 3) {
        return true;
      }
    }
  }
  return false;
}

/** Check the binary container and embedded resource declarations without decoding textures. */
export function validatePartBytes(bytes, slot = 'accessory') {
  if (!PART_SLOTS.includes(slot)) throw new Error(`Unknown GLB part slot "${slot}".`);
  const buffer = bytesToBuffer(bytes);
  const manifest = readManifest(buffer);
  validateManifest(manifest, slot);
  const view = new DataView(buffer);
  const firstChunk = 20 + view.getUint32(12, true);
  let binaryLength;
  for (let offset = firstChunk; offset < buffer.byteLength;) {
    if (offset + 8 > buffer.byteLength) throw new Error('The GLB contains a truncated chunk header.');
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const end = offset + 8 + length;
    if (length % 4 || end > buffer.byteLength) throw new Error('The GLB contains an invalid chunk length.');
    if (type === 0x004e4942) {
      if (offset !== firstChunk) throw new Error('The GLB binary chunk must immediately follow its JSON chunk.');
      binaryLength = length;
    }
    offset = end;
  }
  for (const [index, entry] of (manifest.buffers ?? []).entries()) {
    if (entry.uri !== undefined) continue;
    if (slot === 'character' && index > 0 && entry.extensions?.EXT_meshopt_compression?.fallback === true &&
        manifest.extensionsRequired?.includes('EXT_meshopt_compression')) continue;
    const length = entry.byteLength;
    if (index !== 0 || !Number.isInteger(length) || length < 1 ||
        binaryLength === undefined || length > binaryLength || binaryLength - length > 3) {
      throw new Error('The GLB is missing a valid embedded mesh buffer.');
    }
  }
  if (!hasActiveTriangleMesh(manifest)) throw new Error('The active GLB scene must contain a triangle mesh.');
  return buffer;
}

/** Load a rigid or canonical-skinned part in its authored local coordinates. */
export async function loadPart(bytes, slot = 'accessory') {
  const buffer = validatePartBytes(bytes, slot);
  const manager = new LoadingManager();
  let resourceFailed = false;
  manager.onError = () => { resourceFailed = true; };
  manager.setURLModifier(url => {
    if (/^(data|blob):/i.test(url)) return url;
    throw new Error('Embed all meshes and textures in the GLB before importing.');
  });

  let gltf;
  try {
    gltf = await new GLTFLoader(manager).parseAsync(buffer, '');
  } catch (error) {
    throw new Error(`Could not read the GLB part. ${error.message}`, { cause: error });
  }
  if (resourceFailed) throw new Error('Could not decode an embedded GLB texture or buffer.');
  if (!gltf.scene) throw new Error('The GLB has no active scene.');
  restorePartFit(gltf, slot);
  gltf.scene.userData.partCredits = readAssetCredits(gltf.parser.json.asset);
  gltf.scene.userData.fullOutfit = slot === 'garment' && gltf.parser.json.asset.extras?.anicharacterPart?.coverage === 'outfit';
  let meshCount = 0;
  gltf.scene.traverse(object => {
    if (object.isPoints || object.isLine || object.isCamera || object.isLight) {
      throw new Error('Export the GLB part with triangle meshes only. Remove lines, points, cameras, and lights.');
    }
    if (!object.isMesh) return;
    const count = object.geometry.index?.count ?? object.geometry.attributes.position?.count ?? 0;
    if (count >= 3 && object.geometry.attributes.position?.count >= 3) meshCount++;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) importedMaterials.add(material);
  });
  if (!meshCount) throw new Error('The active GLB scene must contain a triangle mesh.');
  if (slot === 'garment') validateGarmentSource(gltf.scene);
  return gltf.scene;
}
