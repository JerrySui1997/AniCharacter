import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Quaternion, Vector3 } from 'three';
import validator from 'gltf-validator';
import { prepareCharacter, loadCharacter } from '../src/import/character.mjs';
import { GlbWriter, readGlb } from '../src/import/glb.mjs';
import { assembleAvatar } from '../src/avatar.mjs';
import { defaultAppearance } from '../src/project.mjs';
import { exportImportedCharacter } from '../src/io/character-export.mjs';

globalThis.FileReader ??= class {
  async readAsArrayBuffer(blob) { this.result = await blob.arrayBuffer(); this.onloadend(); }
};
const near = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-5, `${value} ≠ ${expected}`);
const file = (name, content) => new File([content], name);
const meshes = root => { const result = []; root.traverse(object => { if (object.isMesh) result.push(object); }); return result; };
async function assertValid(bytes) {
  const { issues } = await validator.validateBytes(bytes, { maxIssues: 10 });
  assert.equal(issues.numErrors, 0, JSON.stringify(issues.messages));
}

// Small original binary fixtures use the actual on-disk MMD layouts.
class Binary {
  blocks = [];
  raw(data) { this.blocks.push(Buffer.from(data)); }
  zero(n) { this.blocks.push(Buffer.alloc(n)); }
  u8(...a) { this.raw(a); }
  i8(n) { this.u8(n & 255); }
  u16(n) { const b = Buffer.alloc(2); b.writeUInt16LE(n); this.raw(b); }
  u32(n) { const b = Buffer.alloc(4); b.writeUInt32LE(n); this.raw(b); }
  f(...xs) { for (const x of xs) { const b = Buffer.alloc(4); b.writeFloatLE(x); this.raw(b); } }
  text(s) { const b = Buffer.from(s); this.u32(b.length); this.raw(b); }
  fixed(s, n) { const b = Buffer.alloc(n); b.write(s); this.raw(b); }
  bytes() { return Buffer.concat(this.blocks); }
}
const vertices = [[0, 0, -2], [10, 0, -2], [0, 20, -2]], uv = [[0, 0], [1, 0], [0, 1]];
function pmx(texture = '', rig = true) {
  const w = new Binary();
  w.raw('PMX '); w.f(2.1); w.u8(8, 1, 0, 1, 1, 1, 1, 1, 1);
  for (const label of ['Local model', 'Model EN', 'Model by Studio', 'Keep credit']) w.text(label);
  w.u32(3);
  vertices.forEach((point, i) => {
    w.f(...point, 0, 0, .62, ...uv[i]);
    if (i === 0) w.u8(0, 0);
    else if (i === 1) { w.u8(1, 0, 1); w.f(.3); }
    else { w.u8(4, 1, 1, 0, 255); w.f(.35, .45, .2, 0); }
    w.f(1);
  });
  w.u32(3); w.u8(0, 1, 2);
  w.u32(texture ? 1 : 0); if (texture) w.text(texture);
  w.u32(1); w.text('Linen'); w.text('Fabric'); w.f(.4, .5, .7, 1, 1, 1, 1, 8, .2, .2, .2);
  w.u8(1); w.f(0, 0, 0, 1, .5); w.i8(texture ? 0 : -1); w.i8(-1); w.u8(0, 1, 0); w.text('Linen memo'); w.u32(3);
  w.u32(rig ? 2 : 0);
  if (rig) for (const [i, label] of ['Control', 'Bend'].entries()) {
    w.text(label); w.text(label + ' EN'); w.f(0, 1 + i * 2, -2); w.i8(i - 1); w.u32(0); w.u16(0); w.f(0, 1, 0);
  }
  w.u32(2); w.text('smile'); w.text('Smile'); w.u8(1, 1); w.u32(1); w.u8(2); w.f(0, 1, -.5);
  w.text('half'); w.text('Half smile'); w.u8(1, 0); w.u32(1); w.u8(0); w.f(.5);
  w.u32(0); w.u32(0); w.u32(0); w.u32(0);
  return w.bytes();
}

function pmd(texture = '') {
  const w = new Binary();
  w.raw('Pmd'); w.f(1); w.fixed('PMD Avatar', 20); w.fixed('Author: Artist', 256);
  w.u32(3);
  vertices.forEach((p, i) => { w.f(...p, 0, 0, 1, ...uv[i]); w.u16(0); w.u16(1); w.u8(i ? 35 : 100, 0); });
  w.u32(3); for (const id of [0, 1, 2]) w.u16(id);
  w.u32(1); w.f(.5, .4, .8, 1, 8, .2, .2, .2, .1, .1, .1); w.u8(255, 0); w.u32(3); w.fixed(texture, 20);
  w.u16(2);
  for (const [i, name] of ['Control', 'Bend'].entries()) {
    w.fixed(name, 20); w.u16(i ? 0 : 65535); w.u16(i ? 0 : 1); w.u8(0); w.u16(0); w.f(0, 1 + 2 * i, -2);
  }
  w.u16(0); w.u16(2);
  w.fixed('base', 20); w.u32(3); w.u8(0);
  for (const i of [2, 0, 1]) { w.u32(i); w.f(...vertices[i]); }
  w.fixed('wink', 20); w.u32(1); w.u8(2); w.u32(0); w.f(0, .5, -1);
  w.u8(0, 0); w.u32(0); w.u8(1); w.fixed('English', 20); w.fixed('Additional credit', 256);
  for (const s of ['Root EN', 'Bend EN', 'Wink EN']) w.fixed(s, 20);
  w.zero(1000); w.u32(0); w.u32(0);
  return w.bytes();
}

function sourceGlb(vrmVersion) {
  const meta = { name: 'Original', authors: ['Artist'], copyrightInformation: 'Original credits' };
  const json = {
    asset: { version: '2.0', copyright: 'Source Studio' }, scene: 0, scenes: [{ nodes: [0, 2, 3] }],
    nodes: [{ name: 'UnusualName', translation: [0, .8, 0], children: [1] }, { name: 'CustomFinger', translation: [0, .2, 0] },
      { name: 'Surface', mesh: 0, skin: 0 }, { name: 'Unskinned', mesh: 1, translation: [0, 1, 0] }],
    skins: [{ joints: [0, 1] }], meshes: [], accessors: [],
    materials: [{ name: 'Warm', pbrMetallicRoughness: { baseColorFactor: [.7, .3, .15, 1] } }, { name: 'Dark' }],
  };
  const w = new GlbWriter(json);
  function acc(array, componentType, type, count, target, extras = {}) {
    return json.accessors.push({ bufferView: w.view(array, target), componentType, type, count, ...extras }) - 1;
  }
  const pos = acc(new Float32Array([0, 0, 0, 1, 0, 0, 0, 2, 0]), 5126, 'VEC3', 3, 34962, { min: [0, 0, 0], max: [1, 2, 0] });
  const ids = acc(new Uint16Array(12), 5123, 'VEC4', 3, 34962);
  const weights = acc(new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), 5126, 'VEC4', 3, 34962);
  const attr = { POSITION: pos, JOINTS_0: ids, WEIGHTS_0: weights };
  json.meshes.push({ primitives: [{ attributes: attr, material: 0 }, { attributes: attr, material: 1 }] }, { primitives: [{ attributes: { POSITION: pos } }] });
  const input = acc(new Float32Array([0, 1]), 5126, 'SCALAR', 2, undefined, { min: [0], max: [1] });
  const output = acc(new Float32Array([0, .2, 0, 0, .3, 0]), 5126, 'VEC3', 2);
  json.animations = [{ channels: [{ target: { node: 1, path: 'translation' }, sampler: 0 }], samplers: [{ input, output }] }];
  if (vrmVersion === 1) {
    json.extensions = { VRMC_vrm: { specVersion: '1.0', meta, humanoid: { humanBones: { hips: { node: 0 }, leftThumbMetacarpal: { node: 1 } } } } };
    json.extensionsUsed = ['VRMC_vrm'];
  } else if (vrmVersion === 0) {
    json.extensions = { VRM: { meta: { title: 'Original', author: 'Artist' }, humanoid: { humanBones: [{ bone: 'hips', node: 0 }, { bone: 'leftThumbProximal', node: 1 }] } } };
    json.extensionsUsed = ['VRM'];
  }
  return w.finish();
}

const obj = '# Author: Studio\nmtllib surface.mtl\no Cutout\nv 0 0 0\nv 1 0 0\nv 0 2 0\nvt 0 0\nvt 1 0\nvt 0 1\nusemtl Silk\nf 1/1 2/2 3/3\n';
function asciiFbx() {
  return `; FBX 7.4.0 project file
FBXHeaderExtension:  {
\tFBXHeaderVersion: 1003
\tFBXVersion: 7400
\tCreator: "Test authoring tool"
}

GlobalSettings:  {
\tProperties70:  {
\t\tP: "UnitScaleFactor", "double", "Number", "",100
\t\tP: "CoordAxis", "int", "Integer", "",0
\t\tP: "CoordAxisSign", "int", "Integer", "",1
\t\tP: "UpAxis", "int", "Integer", "",2
\t\tP: "UpAxisSign", "int", "Integer", "",1
\t\tP: "FrontAxis", "int", "Integer", "",1
\t\tP: "FrontAxisSign", "int", "Integer", "",-1
\t}
}
Objects:  {
\tGeometry: 1, "Geometry::Shape", "Mesh" {
\t\tVertices: *9 {
\t\t\ta: 0,0,0,1,0,0,0,0,2
\t\t}
\t\tPolygonVertexIndex: *3 {
\t\t\ta: 0,1,-3
\t\t}
\t}
\tModel: 2, "Model::Actor", "Mesh" {
\t\tVersion: 232
\t}
}
Connections:  {
\tC: "OO",1,2
\tC: "OO",2,0
}
`;
}

function fbxDataNode(name, values, indent) {
  const tabs = '\t'.repeat(indent);
  return `${tabs}${name}: *${values.length} {\n${tabs}\ta: ${values.join(',')}\n${tabs}}\n`;
}

function texturedFbx(reference) {
  const layers = '\t\tLayerElementUV: 0 {\n\t\t\tMappingInformationType: "ByPolygonVertex"\n\t\t\tReferenceInformationType: "Direct"\n' +
    fbxDataNode('UV', [0, 0, 1, 0, 0, 1], 3) + '\t\t}\n';
  const materials = '\tMaterial: 4, "Material::Silk", "" {\n\t\tShadingModel: "phong"\n\t}\n' +
    `\tTexture: 5, "Texture::Diffuse", "" {\n\t\tFileName: "${reference}"\n\t}\n` +
    `\tVideo: 6, "Video::Image", "Clip" {\n\t\tRelativeFilename: "${reference}"\n\t}\n`;
  return asciiFbx().replace('\t}\n\tModel: 2', layers + '\t}\n\tModel: 2')
    .replace('\n}\nConnections:', '\n' + materials + '}\nConnections:')
    .replace('\tC: "OO",2,0', '\tC: "OO",2,0\n\tC: "OO",4,2\n\tC: "OP",5,4,"DiffuseColor"\n\tC: "OO",6,5');
}

function riggedFbx() {
  let objects = '\tDeformer: 30, "Deformer::Armature", "Skin" {\n\t\tVersion: 101\n\t}\n';
  for (const [i, name] of ['Control', 'Bend'].entries()) {
    const indexes = i ? [1, 2] : [0, 1], weights = i ? [.75, 1] : [1, .25];
    const bind = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 2 + i, 1];
    objects += `\tModel: ${20 + i}, "Model::${name}", "LimbNode" {\n\t\tProperties70:  {\n\t\t\tP: "Lcl Translation", "Lcl Translation", "", "A",0,0,${i ? 1 : 2}\n\t\t}\n\t}\n`;
    objects += `\tDeformer: ${31 + i}, "SubDeformer::${name}", "Cluster" {\n` +
      fbxDataNode('Indexes', indexes, 2) + fbxDataNode('Weights', weights, 2) + fbxDataNode('TransformLink', bind, 2) + '\t}\n';
  }
  objects += '\tGeometry: 40, "Geometry::Smile", "Shape" {\n' + fbxDataNode('Indexes', [2], 2) + fbxDataNode('Vertices', [0, 0, .5], 2) + '\t}\n';
  objects += '\tDeformer: 41, "Deformer::Expressions", "BlendShape" {\n\t\tVersion: 100\n\t}\n';
  objects += '\tDeformer: 42, "SubDeformer::Smile", "BlendShapeChannel" {\n\t\tDeformPercent: 0\n' + fbxDataNode('FullWeights', [100], 2) + '\t}\n';
  const pairs = [[20, 0], [21, 20], [20, 31], [21, 32], [31, 30], [32, 30], [30, 1], [40, 42], [42, 41], [41, 1]];
  return asciiFbx().replace('\n}\nConnections:', '\n' + objects + '}\nConnections:').replace('\tC: "OO",2,0', '\tC: "OO",2,0\n' +
    pairs.map(([a, b]) => `\tC: "OO",${a},${b}`).join('\n'));
}

test('GLB and both VRM versions retain original bytes, skin, scene IDs, material, translation clips and authorship', async () => {
  for (const version of [undefined, 0, 1]) {
    const bytes = sourceGlb(version), format = version === undefined ? 'glb' : 'vrm';
    const result = await prepareCharacter([file('Model.' + format.toUpperCase(), bytes)]);
    assert.equal(result.format, format); assert.equal(result.name, 'Model'); assert.deepEqual(result.bytes, bytes);
    const template = await loadCharacter(result.bytes), surfaces = meshes(template);
    assert.equal(surfaces.length, 3); assert.equal(surfaces[0].isSkinnedMesh, true);
    assert.deepEqual(surfaces.map(m => [m.userData.sourceNode, m.userData.sourceMesh, m.userData.sourcePrimitive]), [[2, 0, 0], [2, 0, 1], [3, 1, 0]]);
    const root = template.getObjectByName('UnusualName'), child = template.getObjectByName('CustomFinger');
    near(root.position.y, .8); near(child.position.y, .2); assert.equal(child.userData.sourceNode, 1);
    assert.equal(template.userData.assetCredits[0].copyright, 'Source Studio');
    assert.equal(template.animations.length, 1); assert.equal(template.animationTranslations.size, 1);
    near([...template.animationTranslations.values()][0].getY(1), .3);
    if (version !== undefined) {
      assert.equal(root.userData.humanoidBone, 'hips'); assert.equal(child.userData.humanoidBone, 'leftThumbMetacarpal');
      assert.ok(template.userData.assetCredits.some(credit => credit.source?.author === 'Artist'));
    }
  }
});

test('only the selected scene and its animation tracks load when two scenes share nodes', async () => {
  const { json, binary } = readGlb(sourceGlb());
  const inactive = json.nodes.push({ name: 'Other actor', mesh: 1, translation: [8, 0, 0] }) - 1;
  json.scene = 1;
  json.scenes = [{ name: 'Other', nodes: [0, 2, 3, inactive] }, { name: 'Selected', nodes: [0, 2, 3] },
    { name: 'Last', nodes: [0, 2, 3] }];
  json.animations[0].name = 'Shared action';
  json.animations[0].channels.push({ sampler: 0, target: { node: inactive, path: 'translation' } });
  const hiddenOutput = json.accessors.push({ ...json.accessors[json.animations[0].samplers[0].output] }) - 1;
  json.animations.push({ name: 'Other action', samplers: [{ input: json.animations[0].samplers[0].input, output: hiddenOutput }],
    channels: [{ sampler: 0, target: { node: inactive, path: 'translation' } }] });
  const writer = new GlbWriter(json);
  writer.append(binary.subarray(0, json.buffers[0].byteLength));
  const original = writer.finish();
  const result = await prepareCharacter([file('shared.glb', original)]);
  assert.deepEqual(result.bytes, original);
  const template = await loadCharacter(result.bytes.slice());
  assert.equal(template.name, 'Selected'); assert.equal(meshes(template).length, 3);
  assert.equal(template.getObjectByName('Other_actor'), undefined);
  assert.deepEqual(template.animations.map(a => [a.name, a.tracks.length]), [['Shared action', 1]]);
  assert.equal(template.animationTranslations.has(hiddenOutput), false);
  assert.equal(readGlb(result.bytes).json.animations.length, 2);
});

function gpuInstances() {
  const json = { asset: { version: '2.0', copyright: 'Instance artist' }, scene: 0, scenes: [{ nodes: [0] }, { nodes: [0] }],
    nodes: [{ name: 'Parent', translation: [.4, .2, .1], scale: [1.1, .9, 1], children: [1] },
      { name: 'Links', mesh: 0, translation: [.125, .125, -.1], children: [2], weights: [.2] }, { name: 'Locator' }],
    accessors: [], meshes: [], extensionsUsed: ['EXT_mesh_gpu_instancing'], extensionsRequired: ['EXT_mesh_gpu_instancing'] };
  const writer = new GlbWriter(json);
  function acc(array, componentType, type, width, extras = {}, target) {
    return json.accessors.push({ bufferView: writer.view(array, target), componentType, type, count: array.length / width, ...extras }) - 1;
  }
  const pos = acc(new Float32Array([-.18, 0, -.1, .18, 0, -.1, 0, .4, .12]), 5126, 'VEC3', 3,
    { min: [-.18, 0, -.1], max: [.18, .4, .12] }, 34962);
  const baseColor = acc(new Uint8Array([255, 128, 64, 255, 255, 255, 255, 255, 128, 255, 255, 255]),
    5121, 'VEC4', 4, { normalized: true }, 34962);
  const delta = acc(new Float32Array([0, 0, 0, 0, 0, 0, 0, .1, 0]), 5126, 'VEC3', 3, { min: [0, 0, 0], max: [0, .1, 0] }, 34962);
  json.meshes.push({ name: 'Link', primitives: [{ attributes: { POSITION: pos, COLOR_0: baseColor }, targets: [{ POSITION: delta }] }],
    extras: { targetNames: ['Lift'] } });
  const attributes = {
    TRANSLATION: acc(new Float32Array([0, .1, 0, 0, 1.2, 0]), 5126, 'VEC3', 3),
    ROTATION: acc(new Int16Array([0, 0, 0, 32767, 0, 0, 23170, 23170]), 5122, 'VEC4', 4, { normalized: true }),
    SCALE: acc(new Float32Array([1, 1, 1, 1.2, .75, 1]), 5126, 'VEC3', 3),
    _COLOR_0: acc(new Uint8Array([255, 128, 255, 255, 128, 255, 0, 255]), 5121, 'VEC4', 4, { normalized: true }),
    _ID: acc(new Uint16Array([7, 9]), 5123, 'SCALAR', 1),
  };
  json.nodes[1].extensions = { EXT_mesh_gpu_instancing: { attributes } };
  const input = acc(new Float32Array([0, 1]), 5126, 'SCALAR', 1, { min: [0], max: [1] });
  const output = acc(new Float32Array([.2, 1]), 5126, 'SCALAR', 1);
  json.animations = [{ name: 'Raise', samplers: [{ input, output }], channels: [{ sampler: 0, target: { node: 1, path: 'weights' } }] }];
  return writer.finish();
}

test('GPU batches expand into independently editable instances with authored TRS, tint, IDs and weight animation', async () => {
  const raw = gpuInstances(), prepared = await prepareCharacter([file('links.glb', raw)]);
  const { json } = readGlb(prepared.bytes);
  assert.ok(!json.extensionsUsed?.includes('EXT_mesh_gpu_instancing'));
  assert.deepEqual(json.scenes, [{ nodes: [0] }, { nodes: [0] }]);
  assert.equal(json.nodes[1].mesh, undefined); assert.deepEqual(json.nodes[1].children, [2, 3, 4]);
  assert.deepEqual(json.animations[0].channels.map(c => c.target.node), [3, 4]);
  await assertValid(prepared.bytes);
  const fresh = await loadCharacter(raw);
  assert.deepEqual(fresh.canonicalBytes, prepared.bytes);
  const template = await loadCharacter(prepared.bytes.slice()), [low, high] = meshes(template);
  assert.equal(low.userData.sourceNode, 3); assert.equal(high.userData.sourceNode, 4);
  assert.equal(low.userData.instanceAttributes._ID, 7); assert.equal(high.userData.instanceAttributes._ID, 9);
  assert.equal(template.userData.assetCredits[0].copyright, 'Instance artist');
  near(high.morphTargetInfluences[high.morphTargetDictionary.Lift], .2);
  near(high.getWorldPosition(new Vector3()).y, .2 + .9 * (1.2 + .125));
  near(high.quaternion.angleTo(new Quaternion(0, 0, Math.SQRT1_2, Math.SQRT1_2)), 0);
  near(high.scale.x, 1.2);
  near(low.geometry.attributes.color.getY(0), (128 / 255) ** 2);
  near(high.geometry.attributes.color.getX(0), 128 / 255); near(high.geometry.attributes.color.getZ(0), 0);
  const avatar = assembleAvatar({ ...defaultAppearance(), base: 'imported', characterModel: 'links', height: .85 }, new Map([['links', template]]));
  try {
    const exported = exportImportedCharacter(prepared.bytes, avatar, template), roundtrip = await loadCharacter(exported);
    await assertValid(exported);
    const displayToSource = avatar.model.parent.matrixWorld.clone().invert();
    const preview = meshes(avatar.model), reopened = meshes(roundtrip);
    assert.equal(reopened.length, 2);
    const rises = [];
    for (const [i, m] of reopened.entries()) {
      const p = preview[i], original = [low, high][i];
      for (let v = 0; v < m.geometry.attributes.position.count; v++) {
        const actual = m.getVertexPosition(v, new Vector3()).applyMatrix4(m.matrixWorld);
        const expected = p.getVertexPosition(v, new Vector3()).applyMatrix4(p.matrixWorld).applyMatrix4(displayToSource);
        near(actual.distanceTo(expected), 0);
        if (!v) rises.push(actual.y - original.getVertexPosition(v, new Vector3()).applyMatrix4(original.matrixWorld).y);
      }
    }
    assert.ok(rises[1] > rises[0] + .02, JSON.stringify(rises));
  } finally { avatar.dispose(); }
});

test('GPU batches with skin, attached feature tables, or mismatched instance counts produce explicit import errors', async () => {
  for (const [edit, expected] of [
    [json => { json.nodes[1].skin = 0; json.skins = [{ joints: [2] }]; }, /GPU-instanced skinning/],
    [json => { json.nodes[1].extensions.EXT_instance_features = { featureIds: [] }; }, /EXT_instance_features/],
    [json => { const id = json.nodes[1].extensions.EXT_mesh_gpu_instancing.attributes._ID; json.accessors[id].count = 1; }, /counts must agree/],
  ]) {
    const { json, binary } = readGlb(gpuInstances());
    edit(json);
    const writer = new GlbWriter(json);
    writer.append(binary.subarray(0, json.buffers[0].byteLength));
    await assert.rejects(prepareCharacter([file('batch.glb', writer.finish())]), expected);
  }
});

test('PMX and PMD preserve material assignments, UVs, signed coordinates, arbitrary joint weights and facial deltas', async () => {
  for (const [format, original, morph] of [['pmx', pmx(), 'smile'], ['pmd', pmd(), 'wink']]) {
    const result = await prepareCharacter([file('Actor.' + format, original)]);
    await assertValid(result.bytes);
    const root = await loadCharacter(result.bytes), [surface] = meshes(root);
    assert.equal(surface.isSkinnedMesh, true); assert.equal(surface.skeleton.bones.length, 2);
    assert.equal(surface.skeleton.bones[1].parent, surface.skeleton.bones[0]);
    assert.equal(surface.skeleton.bones[1].name, 'Bend'); near(surface.skeleton.bones[1].position.y, .16);
    const geometry = surface.geometry, uv = geometry.attributes.uv;
    const right = [0, 1, 2].find(i => uv.getX(i) === 1), high = [0, 1, 2].find(i => uv.getY(i) === 1);
    near(geometry.attributes.position.getX(right), .8); near(geometry.attributes.position.getZ(right), .16);
    near(geometry.attributes.position.getY(high), 1.6); near(geometry.attributes.normal.getZ(high), -1);
    near(geometry.attributes.skinWeight.getX(right), format === 'pmx' ? .3 : .35);
    const delta = geometry.morphAttributes.position[surface.morphTargetDictionary[morph]];
    near(delta.getY(high), format === 'pmx' ? .08 : .04); near(delta.getZ(high), format === 'pmx' ? .04 : .08);
    if (format === 'pmx') near(geometry.morphAttributes.position[surface.morphTargetDictionary.half].getY(high), .04);
    assert.ok(root.userData.assetCredits.some(credit => credit.source?.terms));
    const rest = surface.getVertexPosition(right, new Vector3());
    surface.skeleton.bones[1].position.y += 1;
    root.updateMatrixWorld(true);
    near(surface.getVertexPosition(right, new Vector3()).y - rest.y, format === 'pmx' ? .7 : .65);
  }
});

test('FBX cluster weights and blend shapes move vertices in the converted coordinate basis', async () => {
  const prepared = await prepareCharacter([file('Bones.fbx', riggedFbx())]);
  await assertValid(prepared.bytes);
  const root = await loadCharacter(prepared.bytes), [surface] = meshes(root);
  assert.ok(surface.isSkinnedMesh);
  assert.equal(surface.skeleton.bones.length, 2);
  assert.equal(surface.skeleton.bones[1].name, 'Bend');
  const high = new Vector3(), mid = new Vector3();
  const point = (index, out) => surface.getVertexPosition(index, out).applyMatrix4(surface.matrixWorld);
  near(point(2, high).y, 2);
  const restMid = point(1, mid).y;
  root.getObjectByName('Bend').position.z++;
  root.updateMatrixWorld(true);
  near(point(1, mid).y - restMid, .75);
  near(point(2, high).y, 3);
  surface.morphTargetInfluences[surface.morphTargetDictionary.Smile] = 1;
  near(point(2, high).y, 3.5);
});

test('OBJ, FBX and unrigged MMD remain static; MTL colors, declared FBX axes and source units survive normalization', async () => {
  const converted = await prepareCharacter([file('cutout.obj', obj), file('surface.mtl', 'newmtl Silk\nKd .25 .5 .75\nd .7\n')]);
  await assertValid(converted.bytes); assert.deepEqual(converted.warnings, []);
  const root = await loadCharacter(converted.bytes), [surface] = meshes(root);
  assert.ok(!surface.isSkinnedMesh); assert.equal(surface.material.name, 'Silk'); near(surface.material.opacity, .7);
  assert.equal(surface.geometry.attributes.uv.count, 3);
  assert.equal(root.userData.assetCredits[0].copyright, 'Author: Studio');
  const fbx = await prepareCharacter([file('source.fbx', asciiFbx())]);
  await assertValid(fbx.bytes);
  const group = await loadCharacter(fbx.bytes), [shape] = meshes(group);
  const y = new Vector3().fromBufferAttribute(shape.geometry.attributes.position, 2).applyMatrix4(shape.matrixWorld).y;
  near(y, 2); near(shape.matrixWorld.determinant(), 1);
  assert.equal(group.userData.sourceAsset.extras.fbx.Creator, 'Test authoring tool');
  const mmd = await prepareCharacter([file('static.pmx', pmx('Textures/Missing.png', false))]);
  assert.match(mmd.warnings.join(' '), /Textures\/Missing\.png/);
  assert.ok(!meshes(await loadCharacter(mmd.bytes))[0].isSkinnedMesh);
});

test('multiple primary sources, empty or malformed geometry, missing geometry buffers and ambiguous sidecars are diagnosed', async () => {
  await assert.rejects(prepareCharacter([file('a.obj', obj), file('b.pmd', pmd())]), /exactly one/i);
  await assert.rejects(prepareCharacter([file('a.mtl', '')]), /choose a glb/i);
  await assert.rejects(prepareCharacter([file('a.obj', 'v 0 0 0\nv 1 0 0\n')]), /triangle mesh/i);
  await assert.rejects(prepareCharacter([file('a.obj', 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 200\n')]), /vertex|geometry|triangle/i);
  await assert.rejects(prepareCharacter([file('a.pmx', pmx().subarray(0, 207))]), /invalid|truncated/i);
  await assert.rejects(prepareCharacter([file('a.obj', obj), file('surface.mtl', ''), file('surface.mtl', '')]), /several selected files/i);
  const { json, binary } = readGlb(sourceGlb());
  json.buffers[0].uri = 'https://example.invalid/mesh.bin';
  const external = new GlbWriter(json).finish();
  await assert.rejects(prepareCharacter([file('external.glb', external)]), /companion mesh buffer.*mesh\.bin/i);
  const restored = await prepareCharacter([file('external.glb', external), file('mesh.bin', binary)]);
  assert.ok(!readGlb(restored.bytes).json.buffers[0].uri);
  assert.equal(meshes(await loadCharacter(restored.bytes)).length, 3);
  const missingMtl = await prepareCharacter([file('a.obj', obj)]);
  assert.match(missingMtl.warnings.join(' '), /surface\.mtl/);
});

const edge = process.env.BROWSER_PATH || (process.platform === 'win32' ? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' : '');
test('offline browser resolves nested OBJ/MTL, FBX and MMD textures among duplicate filenames and reports missing images', { skip: !edge || !existsSync(edge) }, async () => {
  const { build } = await import('esbuild'), { chromium } = await import('playwright-core');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const bundle = await build({
    absWorkingDir: root, stdin: { contents: "import * as readers from './src/import/character.mjs'; globalThis.readers = readers;", resolveDir: root },
    bundle: true, format: 'iife', write: false, legalComments: 'none',
    plugins: [{ name: 'installed-modules', setup(api) {
      api.onResolve({ filter: /.*/ }, args => ({
        path: args.path.startsWith('.') ? path.resolve(args.resolveDir, args.path) : fileURLToPath(import.meta.resolve(args.path)), namespace: 'fixture',
      }));
      api.onLoad({ filter: /.*/, namespace: 'fixture' }, async args => ({
        contents: await readFile(args.path, 'utf8'), resolveDir: path.dirname(args.path), loader: 'js',
      }));
    } }],
  });
  const browser = await chromium.launch({ executablePath: edge, headless: true });
  try {
    const context = await browser.newContext({ offline: true }), page = await context.newPage(), network = [];
    context.on('request', request => { if (/^https?:/i.test(request.url())) network.push(request.url()); });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const results = await page.evaluate(async sources => {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 2;
      const context = canvas.getContext('2d'); context.fillStyle = '#ec3412'; context.fillRect(0, 0, 2, 2);
      const located = (file, path) => Object.defineProperty(file, 'webkitRelativePath', { value: path });
      const picture = located(new File([await new Promise(resolve => canvas.toBlob(resolve))], 'Skin.PNG'), 'Pack/Actor/textures/Skin.PNG');
      const decoy = located(new File(['unrelated'], 'skin.png'), 'Pack/Other/skin.png');
      const mtl = located(new File(['newmtl Silk\nKd 1 1 1\nmap_Kd textures/skin.png\n'], 'surface.mtl'), 'Pack/Actor/surface.mtl');
      const results = [];
      for (const [index, [name, raw]] of sources.entries()) {
        const primary = located(new File([Uint8Array.from(raw)], name), 'Pack/Actor/' + name), companions = [primary];
        if (name.endsWith('.obj')) companions.push(mtl);
        if (index < sources.length - 1) companions.push(decoy, picture);
        const result = await globalThis.readers.prepareCharacter(companions);
        const scene = await globalThis.readers.loadCharacter(result.bytes.slice()); // independent restore from project bytes
        let pixel;
        scene.traverse(o => { if (o.isMesh && o.material.map?.image) {
          context.drawImage(o.material.map.image, 0, 0, 2, 2); pixel = [...context.getImageData(0, 0, 1, 1).data];
        } });
        results.push({ pixel, warnings: result.warnings });
      }
      return results;
    }, [['test.obj', [...Buffer.from(obj)]], ['test.pmx', [...pmx('textures/skin.png')]], ['test.pmd', [...pmd('textures\\skin.png')]],
      ['test.fbx', [...Buffer.from(texturedFbx('textures\\skin.png'))]], ['missing.obj', [...Buffer.from(obj)]]]);
    for (const result of results.slice(0, -1)) assert.deepEqual(result.pixel, [236, 52, 18, 255]);
    assert.match(results.at(-1).warnings.join(' '), /skin.png/i); assert.equal(results.at(-1).pixel, undefined);
    assert.deepEqual(network, []);
  } finally { await browser.close(); }
});
