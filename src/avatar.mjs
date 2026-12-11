import * as THREE from 'three';
import { buildHead, identityWeights } from './art/head.mjs';
import { buildHair } from './art/hair.mjs';
import { buildBody } from './art/body.mjs';
import { rigDefinition } from './art/rig.mjs';
import { isImportedPartMaterial } from './io/parts.mjs';
import { bindGarment } from './io/garment.mjs';
import { bindMeshes, positioned } from './binding.mjs';
import { setAvatarPose } from './pose.mjs';
import { createMmdAvatar } from './mmd/avatar.mjs';
import { createOpenAvatar } from './open/avatar.mjs';
import { createBodyShape } from './body/shape.mjs';
import { createImportedAvatar } from './imported-avatar.mjs';

const HEAD_PIVOT = new THREE.Vector3(0, 1.425, 0);
const PIN_MOUNT = new THREE.Vector3(.097, 1.654, .084);
const EXPRESSION_NAMES = ['blink', 'happy', 'aa'];
const empty = Object.freeze({});

function makeRig(root, shoulders) {
  const definition = rigDefinition(shoulders);
  const bones = Object.create(null);
  const positions = new Map(definition.map(j => [j.name, new THREE.Vector3(...j.position)]));
  for (const joint of definition) {
    const bone = new THREE.Bone();
    bone.name = joint.name;
    bone.position.copy(positions.get(joint.name));
    if (joint.parent) bone.position.sub(positions.get(joint.parent));
    (bones[joint.parent] ?? root).add(bone);
    bones[joint.name] = bone;
  }
  root.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(definition.map(j => bones[j.name]));
  return { bones, skeleton, indices: new Map(definition.map((j, index) => [j.name, index])) };
}

/** Release instance resources while keeping materials owned by the imported part library. */
export function releaseMeshes(root, includeImported = false) {
  const geometries = new Set(), materials = new Set(), textures = new Set();
  root.traverse(object => {
    if (object.geometry) geometries.add(object.geometry);
    for (const mat of [].concat(object.material ?? [])) {
      if (!includeImported && isImportedPartMaterial(mat)) continue;
      materials.add(mat);
    }
  });
  for (const mat of materials) {
    for (const value of Object.values(mat)) if (value?.isTexture) textures.add(value);
    mat.dispose();
  }
  for (const texture of textures) { texture.dispose(); if (includeImported) texture.source?.data?.close?.(); }
  for (const geometry of geometries) geometry.dispose();
}

/** Build one independently editable avatar and bind every layer to a common rest skeleton. */
function buildAvatar(appearance, library, templates) {
  if (appearance.base === 'imported') return createImportedAvatar(appearance, library.get(appearance.characterModel));
  if (appearance.base && appearance.base !== 'studio') {
    const template = templates?.get?.(appearance.base) ?? (appearance.base === 'groza-v1' && templates?.scene ? templates : null);
    if (!template) throw new Error(`This character needs the ${appearance.base} asset pack. Open it with a studio that has the same base installed.`);
    if (appearance.base === 'groza-v1') return createMmdAvatar(appearance, template, library);
    return createOpenAvatar(appearance, template, library);
  }
  const root = new THREE.Group();
  root.name = 'AniCharacter';
  const rig = makeRig(root, appearance.shoulders);
  const selected = id => {
    const part = id && library.get(id);
    if (id && !part) throw new Error('A selected library part is unavailable.');
    return part?.clone(true);
  };
  const head = selected(appearance.customHead);
  const hair = selected(appearance.customHair);
  const jacket = selected(appearance.customGarment);
  const accessory = selected(appearance.accessory);
  const layers = [
    ['Head', positioned(head ?? buildHead(appearance), HEAD_PIVOT), 'head', !head, 'head'],
    ['Hair', positioned(hair ?? buildHair(appearance), HEAD_PIVOT), 'head', !hair, 'hair'],
    ['Body and clothing', buildBody(jacket ? { ...appearance, outfit: 'shirt' } : appearance), 'hips', true, null],
  ];
  if (accessory) {
    const offset = PIN_MOUNT.clone().add(new THREE.Vector3(appearance.accessoryX, appearance.accessoryY, appearance.accessoryZ));
    layers.push(['Accessory', positioned(accessory, offset, appearance.accessoryScale), 'head', false, 'accessory']);
  }
  try {
    for (const [name, source, fallback, owned, slot] of layers) {
      const bound = bindMeshes(source, rig, fallback, owned);
      bound.name = name + ' layer';
      bound.traverse(mesh => {
        if (!mesh.isMesh) return;
        if (slot) mesh.userData.partSlot = slot;
        else if (jacket?.userData.fullOutfit && mesh.userData.partSlot === 'garment') mesh.visible = false;
      });
      root.add(bound);
    }
    if (jacket) {
      const garment = bindGarment(library.get(appearance.customGarment), rig.skeleton);
      garment.traverse(mesh => { if (mesh.isMesh) mesh.userData.partSlot = 'garment'; });
      root.add(garment);
    }
  } catch (error) {
    rig.skeleton.dispose();
    releaseMeshes(root);
    throw error;
  }
  const targets = [];
  let triangles = 0;
  root.traverse(mesh => {
    if (!mesh.isMesh) return;
    triangles += (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
    if (mesh.morphTargetDictionary) targets.push(mesh);
  });
  function setValues(values) {
    for (const mesh of targets) {
      for (const [name, value] of Object.entries(values)) {
        const index = mesh.morphTargetDictionary[name];
        if (index !== undefined) mesh.morphTargetInfluences[index] = value;
      }
    }
  }
  function setIdentity(p) { setValues(identityWeights(p)); }
  setIdentity(appearance);
  function preview(pose = 'relaxed', expressions = empty, seconds = 0) {
    setAvatarPose(rig.bones, rig.skeleton, pose, seconds);
    setValues(Object.fromEntries(EXPRESSION_NAMES.map(name => [name, expressions[name] ?? 0])));
    root.updateMatrixWorld(true);
    rig.skeleton.update();
  }
  root.updateMatrixWorld(true);
  return {
    root, bones: rig.bones, skeleton: rig.skeleton, templePivot: PIN_MOUNT.toArray(), triangles: Math.round(triangles),
    preview, setIdentity,
    dispose() { root.removeFromParent(); releaseMeshes(root); rig.skeleton.dispose(); }
  };
}

/** Apply the same anatomical controls to starter rigs and whole imported characters. */
export function assembleAvatar(appearance, library = new Map(), templates = new Map()) {
  const avatar = buildAvatar(appearance, library, templates);
  try {
    const imported = appearance.base === 'imported';
    const shape = createBodyShape(avatar.root, {
      bones: avatar.bones, fit: appearance.fitLandmarks, nativeShoulders: !imported,
      skinJoin: avatar.skinJoin, physique: avatar.physique,
    });
    const pivot = avatar.templePivot ?? (appearance.base === 'groza-v1' ? [.074, 1.606, .064] : null);
    const box = shape.neutralBounds;
    const head = new THREE.Vector3(...shape.landmarks.head);
    const crown = new THREE.Vector3(head.x, Math.max(head.y + .015, box.max.y), head.z);
    const base = box.getCenter(new THREE.Vector3());
    base.y = box.min.y;
    avatar.bodyShape = shape;
    avatar.accessoryMount = {
      offset: [appearance.accessoryX ?? 0, appearance.accessoryY ?? 0, appearance.accessoryZ ?? 0],
      scale: appearance.accessoryScale ?? 1,
    };
    avatar.setBody = values => {
      avatar.preview('rest', {});
      shape.apply(values);
      const shapedHead = shape.point(head, 'head'), top = shape.point(crown, 'head');
      const floor = shape.point(base).y;
      const size = top.y - floor;
      const hands = ['leftHand','rightHand'].map(key => shape.point(new THREE.Vector3(...shape.landmarks[key]), key));
      avatar.framing = {
        minY: floor, maxY: top.y, centerX: (hands[0].x + hands[1].x) / 2, centerZ: head.z,
        width: Math.max(size * .65, Math.abs(hands[0].x - hands[1].x) + size * .15,
          (box.max.x - box.min.x) * size / Math.max(.01, box.max.y - box.min.y)),
        headX: shapedHead.x, headZ: shapedHead.z, headY: (shapedHead.y + top.y) / 2, headSize: Math.max(size * .085, top.y - shapedHead.y),
      };
      if (pivot) avatar.templePivot = shape.point(new THREE.Vector3(...pivot), 'head').toArray();
    };
    avatar.setBody(appearance);
    return avatar;
  } catch (error) {
    avatar.dispose();
    throw error;
  }
}

