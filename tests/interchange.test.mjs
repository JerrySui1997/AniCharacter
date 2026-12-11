import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { exportAvatar } from '../src/io/avatar.mjs';
import { bindGarment } from '../src/io/garment.mjs';
import { loadPart } from '../src/io/parts.mjs';
import { rigDefinition } from '../src/art/rig.mjs';
import { assembleAvatar } from '../src/avatar.mjs';
import { defaultAppearance } from '../src/project.mjs';

// Three's binary exporter reads Blob data through the browser FileReader API.
globalThis.FileReader ??= class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend();
  }
};

function avatarFixture() {
  const root = new THREE.Group();
  const bones = [];
  const bone = (name, parent, x = 0, y = 0) => {
    const item = new THREE.Bone();
    item.name = name;
    item.position.set(x, y, 0);
    parent.add(item);
    bones.push(item);
    return item;
  };
  const hips = bone('hips', root, 0, .8);
  const spine = bone('spine', hips, 0, .2);
  const head = bone('head', spine, 0, .35);
  for (const [name, direction] of [['left', 1], ['right', -1]]) {
    const arm = bone(name + 'UpperArm', spine, direction * .16, .2);
    const forearm = bone(name + 'LowerArm', arm, direction * .22);
    bone(name + 'Hand', forearm, direction * .23);
    const leg = bone(name + 'UpperLeg', hips, direction * .09);
    const shin = bone(name + 'LowerLeg', leg, 0, -.32);
    bone(name + 'Foot', shin, 0, -.33);
  }
  for (const [name, direction] of [['hairLeft', 1], ['hairRight', -1]]) {
    bone(name + 'Tip', bone(name, head, direction * .11), 0, -.2);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0], 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
  geometry.morphTargetsRelative = true;
  geometry.morphAttributes.position = ['blink', 'happy', 'aa'].map((name, i) => {
    const position = new THREE.Float32BufferAttribute([0, .1 * (i + 1), 0, 0, 0, 0, 0, 0, 0], 3);
    position.name = name;
    return position;
  });
  const face = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial({ color: 0x886688 }));
  face.name = 'Face';
  root.add(face);
  root.updateMatrixWorld(true);
  face.bind(new THREE.Skeleton(bones));
  return root;
}

function jsonChunk(buffer) {
  const view = new DataView(buffer);
  assert.equal(view.getUint32(0, true), 0x46546c67);
  assert.equal(view.getUint32(4, true), 2);
  assert.equal(view.getUint32(8, true), buffer.byteLength);
  assert.equal(view.getUint32(16, true), 0x4e4f534a);
  return JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, view.getUint32(12, true))));
}

function packJson(json) {
  const content = new TextEncoder().encode(JSON.stringify(json));
  const chunkLength = Math.ceil(content.length / 4) * 4;
  const buffer = new ArrayBuffer(20 + chunkLength);
  const view = new DataView(buffer);
  [0x46546c67, 2, buffer.byteLength, chunkLength, 0x4e4f534a].forEach((word, index) => {
    view.setUint32(index * 4, word, true);
  });
  new Uint8Array(buffer, 20).fill(0x20);
  new Uint8Array(buffer, 20).set(content);
  return buffer;
}

test('VRM references actual skin nodes, expression deltas and hair joints', async () => {
  const root = avatarFixture();
  const json = jsonChunk(await exportAvatar(root, { name: 'June', authors: ['Artist'] }));
  const vrm = json.extensions.VRMC_vrm;
  const skin = json.skins[0];
  const face = json.nodes.findIndex(node => node.name === 'Face');
  assert.equal(vrm.specVersion, '1.0');
  assert.equal(vrm.meta.name, 'June');
  assert.deepEqual(vrm.meta.authors, ['Artist']);
  assert.equal(vrm.meta.licenseUrl, 'https://vrm.dev/licenses/1.0/');
  assert.equal(json.nodes[vrm.humanoid.humanBones.leftHand.node].name, 'leftHand');
  assert.equal(json.nodes[vrm.humanoid.humanBones.head.node].name, 'head');
  assert.ok(skin.joints.includes(vrm.humanoid.humanBones.head.node));
  assert.equal(json.accessors[skin.inverseBindMatrices].count, skin.joints.length);
  assert.equal(json.nodes[face].skin, 0);
  assert.ok(json.scenes[json.scene].nodes.includes(face));
  assert.equal(root.getObjectByName('Face').parent, root);
  for (const [index, preset] of ['blink', 'happy', 'aa'].entries()) {
    const bind = vrm.expressions.preset[preset].morphTargetBinds[0];
    assert.deepEqual(bind, { node: face, index, weight: 1 });
    assert.equal(json.meshes[json.nodes[face].mesh].extras.targetNames[bind.index], preset);
  }
  assert.deepEqual(
    json.extensions.VRMC_springBone.springs.map(spring => spring.joints.map(joint => json.nodes[joint.node].name)),
    [['hairLeft', 'hairLeftTip'], ['hairRight', 'hairRightTip']],
  );
  assert.equal(json.materials[0].extensions.VRMC_materials_mtoon.specVersion, '1.0');
  assert.ok(json.materials[0].pbrMetallicRoughness.baseColorFactor);
  assert.equal(root.getObjectByName('Face').material.color.getHex(), 0x886688);
});

test('avatar export keeps skin hierarchy beneath transformed groups', async () => {
  const root = avatarFixture();
  const mount = new THREE.Group();
  mount.name = 'Placement';
  mount.position.x = .17;
  root.add(mount);
  mount.add(root.getObjectByName('Face'));
  const json = jsonChunk(await exportAvatar(root, { format: 'glb' }));
  const face = json.nodes.findIndex(node => node.name === 'Face');
  assert.ok(!json.scenes[json.scene].nodes.includes(face));
  assert.deepEqual(json.nodes.find(node => node.name === 'Placement').children, [face]);
});

test('plain GLB preserves the skin and is free from VRM extensions', async () => {
  const bytes = await exportAvatar(avatarFixture(), { format: 'glb' });
  const json = jsonChunk(bytes);
  assert.equal(json.skins.length, 1);
  assert.equal(json.meshes[0].primitives[0].targets.length, 3);
  assert.equal((json.extensionsUsed ?? []).some(name => name.startsWith('VRMC_')), false);

  const { scene } = await new GLTFLoader().parseAsync(bytes, '');
  const face = scene.getObjectByName('Face');
  scene.updateMatrixWorld(true);
  assert.equal(face.isSkinnedMesh, true);
  assert.deepEqual({ ...face.morphTargetDictionary }, { blink: 0, happy: 1, aa: 2 });
  const vertex = new THREE.Vector3();
  assert.ok(Math.abs(face.getVertexPosition(1, vertex).y) < 1e-6);
  scene.getObjectByName('spine').position.y += .14;
  scene.updateMatrixWorld(true);
  assert.ok(Math.abs(face.getVertexPosition(1, vertex).y - .14) < 1e-6);
});

test('VRM rejects missing required bones and invalid humanoid topology', async () => {
  const root = avatarFixture();
  root.getObjectByName('leftHand').name = 'knuckle';
  await assert.rejects(exportAvatar(root), /leftHand/);
  const other = avatarFixture();
  other.add(other.getObjectByName('leftHand'));
  await assert.rejects(exportAvatar(other), /leftHand.*leftLowerArm/);
  const misplacedHead = avatarFixture();
  misplacedHead.getObjectByName('leftHand').add(misplacedHead.getObjectByName('head'));
  await assert.rejects(exportAvatar(misplacedHead), /head.*spine/);
});

test('GLB part import retains artist geometry, color and local transform', async () => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color: 0x30aab7 }));
  mesh.name = 'Accessory';
  mesh.position.set(.2, .4, .8);
  const source = await new GLTFExporter().parseAsync(mesh, { binary: true });
  const bytesWithPadding = new Uint8Array(source.byteLength + 10);
  bytesWithPadding.set(new Uint8Array(source), 5);
  const loaded = await loadPart(bytesWithPadding.subarray(5, -5));
  assert.equal(loaded.isGroup, true);
  const part = loaded.getObjectByName('Accessory');
  assert.equal(part.geometry.attributes.position.count, 24);
  assert.equal(part.material.color.getHex(), 0x30aab7);
  assert.deepEqual(part.position.toArray(), [.2, .4, .8]);

  const root = avatarFixture();
  root.getObjectByName('head').add(loaded);
  const json = jsonChunk(await exportAvatar(root));
  const accessory = json.nodes.find(node => node.name === 'Accessory');
  const material = json.materials[json.meshes[accessory.mesh].primitives[0].material];
  assert.equal(material.extensions?.VRMC_materials_mtoon, undefined);
});

test('GLB part import rejects external assets, skin and empty scenes', async () => {
  const empty = { asset: { version: '2.0' }, scenes: [{ nodes: [] }], scene: 0 };
  await assert.rejects(loadPart(packJson({ ...empty, images: [{ uri: 'missing.png' }] })), /embed/i);
  await assert.rejects(loadPart(await exportAvatar(avatarFixture(), { format: 'glb' })), /skin/i);
  await assert.rejects(loadPart(packJson(empty)), /triangle mesh/i);
  await assert.rejects(loadPart(new Uint8Array([0, 1, 2])), /GLB 2.0/i);
});

test('rigid head and hair slots retain the authored morph target and rest weight', async () => {
  const geometry = new THREE.PlaneGeometry();
  const delta = new THREE.Float32BufferAttribute([0, -.1, 0, 0, -.1, 0, 0, 0, 0, 0, 0, 0], 3);
  delta.name = 'blink';
  geometry.morphTargetsRelative = true;
  geometry.morphAttributes.position = [delta];
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
  mesh.name = 'Fringe';
  mesh.morphTargetInfluences[0] = .21;
  const bytes = await new GLTFExporter().parseAsync(mesh, { binary: true });
  for (const slot of ['head', 'hair']) {
    const part = (await loadPart(bytes, slot)).getObjectByName('Fringe');
    assert.equal(part.morphTargetInfluences[part.morphTargetDictionary.blink], .21);
    assert.ok(Math.abs(part.geometry.morphAttributes.position[0].getY(0) + .1) < 1e-6);
  }
  await assert.rejects(loadPart(bytes, 'garment'), /must be skinned/);
});

function templateRig(width, jointNames) {
  const root = new THREE.Group();
  const byName = new Map();
  for (const { name, parent, position } of rigDefinition(width)) {
    const bone = new THREE.Bone();
    bone.name = name;
    bone.position.fromArray(position);
    if (parent) {
      const parentDefinition = rigDefinition(width).find(item => item.name === parent);
      bone.position.sub(new THREE.Vector3().fromArray(parentDefinition.position));
    }
    (byName.get(parent) ?? root).add(bone);
    byName.set(name, bone);
  }
  root.updateMatrixWorld(true);
  const selectedBones = jointNames ? jointNames.map(name => byName.get(name)) : [...byName.values()];
  return { root, skeleton: new THREE.Skeleton(selectedBones) };
}

test('garment rebinds GLB weights at both shoulder widths and deforms with the target joint', async () => {
  const source = templateRig(.5, ['hips', 'leftUpperArm', 'leftShoulder']);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([.2, 1.3, .1, .25, 1.2, .1, .33, 1.3, .1], 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2));
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([1, 0, 0, 0, 2, 1, 0, 0, 1, 0, 0, 0], 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute([.75, .25, 0, 0, .5, .5, 0, 0, 1, 0, 0, 0], 4));
  const shirt = new THREE.SkinnedMesh(geometry, new THREE.MeshStandardMaterial({ color: '#abbcce' }));
  shirt.name = 'Template Shirt';
  shirt.position.x = .04;
  source.root.add(shirt);
  shirt.bind(source.skeleton);
  const bytes = await new GLTFExporter().parseAsync(source.root, { binary: true });
  const imported = await loadPart(bytes, 'garment');
  const sourceMesh = imported.getObjectByName('Template_Shirt');
  const vertex = new THREE.Vector3();
  for (const width of [0, 1]) {
    const target = assembleAvatar(
      { ...defaultAppearance(), shoulders: width, customGarment: 'template-shirt' },
      new Map([['template-shirt', imported]]),
    );
    const fitted = target.root.getObjectByName('Template_Shirt');
    assert.equal(fitted.skeleton, target.skeleton);
    assert.equal(fitted.material, sourceMesh.material);
    assert.deepEqual([...fitted.geometry.getAttribute('uv').array], [0, 0, 1, 0, 0, 1]);
    assert.equal(fitted.geometry.getAttribute('skinIndex').getX(0), 6);
    const neutralX = .24 + (width - .5) * .055 * .75;
    assert.ok(Math.abs(fitted.getVertexPosition(0, vertex).x - neutralX) < 1e-6);
    target.root.getObjectByName('leftUpperArm').position.y += .2;
    target.root.updateMatrixWorld(true);
    assert.ok(Math.abs(fitted.getVertexPosition(0, vertex).y - 1.45) < 1e-6);
    target.dispose();
  }
  assert.ok(Math.abs(sourceMesh.geometry.getAttribute('position').getX(0) - .2) < 1e-6);

  const incompatible = templateRig(.5);
  incompatible.skeleton.bones.find(bone => bone.name === 'leftUpperArm').name = 'missing';
  assert.throws(() => bindGarment(imported, incompatible.skeleton), /leftUpperArm/);
  source.skeleton.bones[1].name = 'noncanonical';
  const incorrect = await new GLTFExporter().parseAsync(source.root, { binary: true });
  await assert.rejects(loadPart(incorrect, 'garment'), /canonical.*joint/i);
});
