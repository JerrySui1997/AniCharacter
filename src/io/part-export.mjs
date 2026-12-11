import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { clone as cloneRig } from 'three/addons/utils/SkeletonUtils.js';
import { exportAvatar } from './avatar.mjs';
import { writeAssetCredits } from './credits.mjs';
import { addRestOffset } from './part-fit.mjs';

const IDENTITY = new Set(['jawTaper', 'eyeScale', 'browTilt', 'pupilSize']);

function bakedAttribute(base, morphs, influences, relative, normal = false) {
  const active = (morphs ?? []).map((target,i) => [target,influences?.[i] || 0]).filter(([,weight]) => weight !== 0);
  if (!base || !active.length) return base;
  const output = new THREE.Float32BufferAttribute(new Float32Array(base.count*3),3);
  const neutral = new THREE.Vector3(), point = new THREE.Vector3(), delta = new THREE.Vector3();
  for (let i=0; i<base.count; i++) {
    neutral.fromBufferAttribute(base,i); point.copy(neutral);
    for (const [target,weight] of active) {
      delta.fromBufferAttribute(target,i);
      if (!relative) delta.sub(neutral);
      point.addScaledVector(delta,weight);
    }
    if (normal) point.normalize();
    output.setXYZ(i,point.x,point.y,point.z);
  }
  return output;
}

/** Bake active morphs and retain only joints used by this garment mesh. */
function prepareGarmentMesh(mesh, rest) {
  if (!mesh.isSkinnedMesh) throw new Error('Every garment mesh must be skinned.');
  const source = mesh.geometry;
  const geometry = source.clone();
  let skeleton;
  try {
    const index = geometry.attributes.skinIndex;
    const weights = geometry.attributes.skinWeight;
    const position = geometry.attributes.position;
    if (!index || !weights || !position) throw new Error('Every garment mesh must have skin weights.');
    const used = new Set();
    for (let i = 0; i < index.count; i++) {
      for (let c = 0; c < 4; c++) {
        if (weights.getComponent(i, c) > 0) used.add(index.getComponent(i, c));
      }
    }
    const ordered = [...used].sort((a, b) => a - b);
    const lookup = new Map(ordered.map((old, i) => [old, i]));
    for (let i = 0; i < index.count; i++) {
      for (let c = 0; c < 4; c++) index.setComponent(i, c, lookup.get(index.getComponent(i, c)) ?? 0);
    }
    let hasRestOffsets = false;
    for (const channel of ['position','normal']) {
      const base = source.attributes[channel], relative = source.morphTargetsRelative;
      const baked = bakedAttribute(base,source.morphAttributes[channel],mesh.morphTargetInfluences,relative,channel === 'normal');
      if (base !== baked) geometry.setAttribute(channel,baked);
      if (rest) {
        const neutral = bakedAttribute(rest[channel],channel === 'position' ? rest.morphPosition : rest.morphNormal,
          mesh.morphTargetInfluences,relative,channel === 'normal');
        if (addRestOffset(geometry,channel,neutral)) hasRestOffsets = true;
      }
    }
    if (rest && addRestOffset(geometry,'tangent',rest.tangent)) hasRestOffsets = true;
    geometry.morphAttributes = {};
    if (!geometry.attributes.normal) geometry.computeVertexNormals();
    skeleton = new THREE.Skeleton(
      ordered.map(i => mesh.skeleton.bones[i]),
      ordered.map(i => mesh.skeleton.boneInverses[i].clone()),
    );
    const original = { geometry: mesh.geometry, skeleton: mesh.skeleton,
      influences: mesh.morphTargetInfluences, dictionary: mesh.morphTargetDictionary };
    mesh.geometry = geometry;
    mesh.skeleton = skeleton;
    mesh.morphTargetInfluences = undefined;
    mesh.morphTargetDictionary = undefined;
    return { hasRestOffsets, used:ordered, restore() {
      mesh.geometry = original.geometry;
      mesh.skeleton = original.skeleton;
      mesh.morphTargetInfluences = original.influences;
      mesh.morphTargetDictionary = original.dictionary;
      geometry.dispose();
      skeleton.dispose();
    } };
  } catch (error) {
    geometry.dispose();
    skeleton?.dispose();
    throw error;
  }
}

/** Export a visible slot from a neutral avatar; rigid parts use head or temple pivot coordinates. */
export async function exportCharacterPart({ root, bones, bodyShape, accessoryMount }, slot, { name = slot, source = null, credits = [], templePivot = [.074, 1.606, .064] } = {}) {
  if (!root?.isObject3D || !['head', 'hair', 'accessory', 'garment', 'body'].includes(slot)) throw new Error('Choose a valid character part.');
  root.updateMatrixWorld(true);
  const selected = [];
  root.traverseVisible(object => { if (object.isMesh && object.userData.partSlot === slot) selected.push(object); });
  if (!selected.length) throw new Error(`No visible ${slot} meshes to export.`);
  if (slot === 'garment' || slot === 'body') {
    const replica = cloneRig(root), copies = new Map(), usedJoints = new Set(), prepared = [];
    function pair(original,copy) {
      copies.set(original,copy);
      if (copy.isMesh && copy.userData.partSlot !== slot) copy.visible = false;
      for (let i=0; i<original.children.length; i++) pair(original.children[i],copy.children[i]);
    }
    pair(root,replica);
    try {
      if (slot === 'garment') {
        for (const mesh of selected) {
          const entry = prepareGarmentMesh(copies.get(mesh),bodyShape?.restSurface(mesh));
          prepared.push(entry);
          for (const i of entry.used) {
            for (let node=mesh.skeleton.bones[i]; node; node=node.parent) usedJoints.add(node);
          }
        }
      }
      const restJoints = new Map();
      for (const joint of usedJoints) {
        const rest = bodyShape?.restJointPosition(joint);
        if (rest && copies.has(joint) && joint.position.distanceToSquared(rest) > 1e-14) restJoints.set(copies.get(joint),rest);
      }
      return await exportAvatar(replica, { name, format: 'glb', source, credits, partSlot: slot,
        partRestJoints: restJoints.size || prepared.some(entry => entry.hasRestOffsets) ? restJoints : null });
    } finally {
      for (const entry of prepared) entry.restore();
    }
  }
  const pivot = new THREE.Vector3();
  if (slot === 'accessory') pivot.fromArray(templePivot).applyMatrix4(root.matrixWorld);
  else if (bones?.head) bones.head.getWorldPosition(pivot);
  else throw new Error('A head joint is required to export this part.');
  const output = new THREE.Group(); output.name = name;
  const point = new THREE.Vector3(), transformed = new THREE.Vector3();
  for (const mesh of selected) {
    const geometry = mesh.geometry.clone();
    const position = geometry.attributes.position;
    const morphs = geometry.morphAttributes.position || [];
    const dictionary = mesh.morphTargetDictionary || {};
    const identity = Object.entries(dictionary).filter(([key]) => IDENTITY.has(key));
    const expressions = Object.entries(dictionary).filter(([key]) => !IDENTITY.has(key));
    const normalMorphs = geometry.morphAttributes.normal || [];
    const normalTargets = expressions.map(([key]) => { const a = new THREE.Float32BufferAttribute(new Float32Array(position.count * 3), 3); a.name = key; return a; });
    const targets = expressions.map(([key]) => { const a = new THREE.Float32BufferAttribute(new Float32Array(position.count * 3), 3); a.name = key; return a; });
    function skin(v, index) {
      if (mesh.isSkinnedMesh) mesh.applyBoneTransform(index, v);
      return v.applyMatrix4(mesh.matrixWorld);
    }
    for (let i = 0; i < position.count; i++) {
      point.fromBufferAttribute(position, i);
      for (const [, index] of identity) {
        const influence = mesh.morphTargetInfluences?.[index] || 0;
        if (influence && morphs[index]) {
          transformed.fromBufferAttribute(morphs[index], i);
          if (!geometry.morphTargetsRelative) transformed.sub(new THREE.Vector3().fromBufferAttribute(position, i));
          point.addScaledVector(transformed, influence);
        }
      }
      const base = skin(point.clone(), i);
      for (let j = 0; j < expressions.length; j++) {
        const index = expressions[j][1], attr = morphs[index];
        if (!attr) continue;
        transformed.fromBufferAttribute(attr, i);
        if (!geometry.morphTargetsRelative) transformed.sub(new THREE.Vector3().fromBufferAttribute(position, i));
        const delta = skin(point.clone().add(transformed), i).sub(base);
        targets[j].setXYZ(i, delta.x, delta.y, delta.z);
        if (normalMorphs[index]) {
          const normal = new THREE.Vector3().fromBufferAttribute(normalMorphs[index], i);
          if (!geometry.morphTargetsRelative && geometry.attributes.normal) normal.sub(new THREE.Vector3().fromBufferAttribute(geometry.attributes.normal, i));
          const origin = skin(new THREE.Vector3(), i);
          const direction = skin(normal, i).sub(origin);
          normalTargets[j].setXYZ(i, direction.x, direction.y, direction.z);
        }
      }
      base.sub(pivot); position.setXYZ(i, base.x, base.y, base.z);
    }
    geometry.deleteAttribute('skinIndex'); geometry.deleteAttribute('skinWeight');
    geometry.morphAttributes = targets.length ? { position: targets, ...(normalMorphs.length ? { normal: normalTargets } : {}) } : {};
    geometry.morphTargetsRelative = true;
    if (identity.some(([, i]) => mesh.morphTargetInfluences?.[i])) geometry.computeVertexNormals();
    else if (geometry.attributes.normal) geometry.attributes.normal.applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld));
    const part = new THREE.Mesh(geometry, mesh.material); part.name = mesh.name; output.add(part);
  }
  const exporter = new GLTFExporter();
  exporter.register(writer => ({ afterParse() {
    writer.json.scenes[writer.json.scene ?? 0].name = name;
    writeAssetCredits(writer.json.asset, { source, credits });
    const headScale = bodyShape?.headScale ?? 1;
    const scale = headScale * (slot === 'accessory' ? accessoryMount?.scale ?? 1 : 1);
    const offset = slot === 'accessory' ? (accessoryMount?.offset ?? [0,0,0]).map(v => v*headScale) : [0,0,0];
    if (scale !== 1 || offset.some(v => v !== 0)) {
      writer.json.asset.extras = { ...writer.json.asset.extras, anicharacterPart:{slot,fit:{version:1,scale,offset}} };
    }
  }}));
  try { return await exporter.parseAsync(output, { binary: true, onlyVisible: true, trs: true }); }
  finally { output.traverse(object => { if (object.geometry) object.geometry.dispose(); }); }
}

