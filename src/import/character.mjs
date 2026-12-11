import { configureHairForEditor } from '../standard-hair.mjs';
import { prepareStandardFace } from '../face/standard.mjs';
import { restoreFacePaint } from '../face/paint-export.mjs';
import { readFacePaint } from '../face/paint-controls.mjs';
import { loadBodyPhysique } from '../body/physique.mjs';
import { LoadingManager } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { readAssetCredits } from '../io/credits.mjs';
import { extension, LocalFiles } from './files.mjs';
import { asArrayBuffer, byteView, embedGlb, readGlb, requireEmbedded } from './glb.mjs';
import { expandGpuInstances, hasGpuInstances } from './instances.mjs';
import { convertLegacy } from './legacy.mjs';
import { convertMmd } from './mmd.mjs';

/*!
 * meshoptimizer, Copyright (C) 2016-2024 Arseny Kapoulkine.
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */

const formats = new Set(['glb', 'vrm', 'pmx', 'pmd', 'fbx', 'obj']);
const preparedTemplates = new WeakMap();

/** Identify a selectable primary model among local files or a selected directory. */
export function isCharacterFile(file) {
  return typeof file?.name === 'string' && formats.has(extension(file.name));
}

function validateScene(root) {
  if (!root) throw new Error('The file has no active scene.');
  let meshes = 0;
  root.traverse(object => {
    if (!object.matrixWorld.elements.every(Number.isFinite)) throw new Error('The character has an invalid object transform.');
    if (!object.isMesh) return;
    const geometry = object.geometry, position = geometry?.getAttribute('position'), index = geometry?.index;
    const count = index?.count ?? position?.count ?? 0;
    if (!position || position.count < 3 || count < 3 || count % 3) throw new Error('The character contains an invalid triangle mesh.');
    for (let i = 0; i < position.count; i++) {
      if (!Number.isFinite(position.getX(i)) || !Number.isFinite(position.getY(i)) || !Number.isFinite(position.getZ(i))) {
        throw new Error('A character mesh has nonfinite vertex positions.');
      }
    }
    if (index) for (let i = 0; i < index.count; i++) {
      const vertex = index.getX(i);
      if (!Number.isInteger(vertex) || vertex < 0 || vertex >= position.count) throw new Error('A triangle refers to an unknown vertex.');
    }
    if (object.isSkinnedMesh) {
      const ids = geometry.getAttribute('skinIndex'), weights = geometry.getAttribute('skinWeight');
      if (!object.skeleton?.bones.length || ids?.count !== position.count || weights?.count !== position.count) {
        throw new Error('The character has an incomplete skin or joint list.');
      }
      for (let i = 0; i < position.count; i++) for (let j = 0; j < Math.min(ids.itemSize, 4); j++) {
        const weight = weights.getComponent(i, j), id = ids.getComponent(i, j);
        if (!Number.isFinite(weight) || weight < 0 || (weight > 0 && !object.skeleton.bones[id])) {
          throw new Error('The character has an invalid skin weight or joint index.');
        }
      }
    }
    meshes++;
  });
  if (!meshes) throw new Error('The active scene must contain a triangle mesh.');
}

function humanoidRoles(json) {
  const roles = new Map(), vrm = json.extensions?.VRMC_vrm, legacy = json.extensions?.VRM;
  if (vrm) {
    for (const [role, value] of Object.entries(vrm.humanoid?.humanBones ?? {})) roles.set(value.node, role);
  } else if (legacy) {
    for (const { bone, node } of legacy.humanoid?.humanBones ?? []) {
      // VRM 1 renamed the first and second joints of each thumb.
      const role = bone.replace(/ThumbProximal$/, 'ThumbMetacarpal').replace(/ThumbIntermediate$/, 'ThumbProximal');
      roles.set(node, role);
    }
  }
  return roles;
}

function validateNodes(json) {
  const nodes = json.nodes ?? [], status = new Uint8Array(nodes.length);
  function visit(index) {
    if (!Number.isInteger(index) || !nodes[index]) throw new Error('A scene node references an unknown child.');
    if (status[index] === 1) throw new Error('The character hierarchy contains a cycle.');
    if (status[index] === 2) return;
    status[index] = 1;
    for (const child of nodes[index].children ?? []) visit(child);
    status[index] = 2;
  }
  for (const scene of json.scenes ?? []) for (const index of scene.nodes ?? []) visit(index);
}

function sourceCredits(json) {
  const credits = readAssetCredits(json.asset);
  const vrm = json.extensions?.VRMC_vrm?.meta || json.extensions?.VRM?.meta;
  if (vrm) {
    const author = vrm.authors?.join(', ') || vrm.author;
    const name = vrm.name || vrm.title;
    const terms = [vrm.licenseName, vrm.otherLicenseUrl, vrm.otherLicenseURL, vrm.licenseUrl].filter(Boolean).join('\n');
    const source = Object.fromEntries(Object.entries({ name, author, terms }).filter(([, value]) => typeof value === 'string' && value.trim()));
    if (Object.keys(source).length || vrm.copyrightInformation) {
      credits.push({ ...(Object.keys(source).length && { source }), ...(vrm.copyrightInformation && { copyright: vrm.copyrightInformation }) });
    }
  }
  return credits;
}

function sourcePlugin(parser) {
  const json = parser.json;
  configureHairForEditor(json);
  const roles = humanoidRoles(json);
  const selected = json.scenes?.[json.scene ?? 0];
  if (!selected) throw new Error('The file has no active scene.');
  // The Three parser caches one Object3D per node. Loading two scenes with a common root reparents that object.
  const visible = new Set(), pending = [...(selected.nodes ?? [])];
  while (pending.length) {
    const id = pending.pop();
    if (visible.has(id)) continue;
    visible.add(id);
    for (const child of json.nodes[id].children ?? []) pending.push(child);
  }
  json.scenes = [selected];
  json.scene = 0;
  for (const [index] of (json.nodes ?? []).entries()) if (!visible.has(index)) json.nodes[index] = {};
  if (json.animations) json.animations = json.animations.flatMap((clip, index) => {
    const channels = clip.channels.filter(channel => visible.has(channel.target.node));
    return channels.length ? [{ ...clip, name: clip.name ?? 'animation_' + index, channels }] : [];
  });
  return {
    name: 'AniCharacterSource',
    beforeRoot() {
      for (const [index, node] of (json.nodes ?? []).entries()) {
        node.extras = { ...node.extras, sourceNode: index };
        if (roles.has(index)) { node.isBone = true; node.extras.humanoidBone = roles.get(index); }
      }
      for (const [index, mesh] of (json.meshes ?? []).entries()) mesh.extras = { ...mesh.extras, sourceMesh: index };
    },
    afterRoot(gltf) {
      const scene = gltf.scene;
      if (!scene) return;
      // Multi-primitive meshes have an owning node and one child Mesh per glTF primitive.
      scene.traverse(object => {
        if (!object.isMesh) return;
        const reference = parser.associations.get(object) ?? {};
        let owner = object;
        while (owner && !Number.isInteger(parser.associations.get(owner)?.nodes)) owner = owner.parent;
        if (owner) object.userData.sourceNode = parser.associations.get(owner).nodes;
        object.userData.sourceMesh = reference.meshes ?? object.userData.sourceMesh;
        const meshDefinition = json.meshes?.[object.userData.sourceMesh];
        if (Array.isArray(meshDefinition?.extras?.targetNames)) object.userData.sourceTargetNames = [...meshDefinition.extras.targetNames];
        object.userData.sourcePrimitive = reference.primitives ?? (object !== owner && object.parent?.isGroup ? object.parent.children.indexOf(object) : 0);
      });
    },
  };
}

/** Decode a reusable character template with its original scene, rig, blend shapes and attribution. */
export async function loadCharacter(input, { physiqueProfiles = globalThis.AniCharacterPhysiqueProfiles } = {}) {
  if (preparedTemplates.has(input)) {
    const template = preparedTemplates.get(input);
    preparedTemplates.delete(input);
    return template;
  }
  const source = readGlb(input);
  const paintBase = restoreFacePaint(source);
  const record = paintBase ? readGlb(paintBase) : source, { json } = record;
  requireEmbedded(json);
  validateNodes(json);
  if (json.extensionsUsed?.includes('KHR_draco_mesh_compression')) throw new Error('This character uses Draco compression. Export a GLB with uncompressed or meshopt geometry.');
  if (json.extensionsRequired?.includes('KHR_texture_basisu')) throw new Error('This character requires KTX2 textures. Export the character with PNG or JPEG textures.');
  const manager = new LoadingManager();
  let failed = false;
  manager.onError = () => { failed = true; };
  manager.setURLModifier(url => {
    if (/^(blob|data):/i.test(url)) return url;
    throw new Error(`Character resource "${url}" is missing from the saved model.`);
  });
  const loader = () => new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder);
  const expanded = hasGpuInstances(json) ? await expandGpuInstances(record, loader()) : null;
  const gltf = await loader().register(sourcePlugin).parseAsync(asArrayBuffer(expanded?.bytes ?? record.bytes), '');
  if (failed) throw new Error('An embedded character image or buffer could not be decoded.');
  validateScene(gltf.scene);
  const root = gltf.scene;
  if (paintBase) {
    root.facePaintBase = paintBase;
    root.facePaintInitial = readFacePaint(json.asset.extras.aniFacePaint.settings);
  }
  if (expanded) {
    root.canonicalBytes = expanded.bytes;
    root.importWarnings = expanded.warnings;
  }
  root.animations = gltf.animations;
  root.animationTranslations = new Map();
  for (const animation of gltf.parser.json.animations ?? []) {
    for (const channel of animation.channels ?? []) {
      if (channel.target.path !== 'translation') continue;
      const output = animation.samplers[channel.sampler].output;
      if (!root.animationTranslations.has(output)) root.animationTranslations.set(output, await gltf.parser.getDependency('accessor', output));
    }
  }
  root.userData.sourceAsset = json.asset;
  root.standardFace = prepareStandardFace(root, json);
  root.bodyPhysique = await loadBodyPhysique(record.bytes, json, physiqueProfiles);
  root.userData.assetCredits = sourceCredits(json);
  const vrm = json.extensions?.VRMC_vrm || json.extensions?.VRM;
  if (vrm) root.userData.vrmMeta = vrm.meta ?? {};
  return root;
}

/** Import one selected character plus optional local material, texture and buffer files. */
export async function prepareCharacter(selection) {
  const files = Array.from(selection ?? []);
  const primary = files.filter(isCharacterFile);
  if (primary.length !== 1) throw new Error(primary.length ? 'Choose exactly one character model per import, together with its companion files.' :
    'Choose a GLB, VRM, FBX, OBJ, PMX or PMD character model.');
  const file = primary[0], format = extension(file.name), name = file.name.slice(0, -(format.length + 1)) || 'Character';
  const local = new LocalFiles(files, file);
  const input = byteView(await file.arrayBuffer());
  let bytes;
  try {
    if (format === 'glb' || format === 'vrm') bytes = await embedGlb(input, local);
    else if (format === 'pmx' || format === 'pmd') bytes = await convertMmd(input, format, local);
    else bytes = await convertLegacy(input, format, local, validateScene);
    const template = await loadCharacter(bytes);
    if (template.canonicalBytes) {
      bytes = template.canonicalBytes;
      for (const warning of template.importWarnings) local.warnings.add(warning);
    }
    preparedTemplates.set(bytes, template);
  } catch (cause) {
    throw new Error(`Cannot import "${file.name}". ${cause.message}`, { cause });
  }
  return { name, format, bytes, warnings: [...local.warnings] };
}
