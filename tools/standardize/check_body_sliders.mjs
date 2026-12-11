import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { Vector3 } from 'three';
import validator from 'gltf-validator';
import { assembleAvatar } from '../../src/avatar.mjs';
import { BODY_PRESETS } from '../../src/body/traits.mjs';
import { loadCharacter } from '../../src/import/character.mjs';
import { humanoidBones, inferFitAxes } from '../../src/imported-avatar.mjs';
import { exportImportedCharacter } from '../../src/io/character-export.mjs';
import { defaultAppearance } from '../../src/project.mjs';

// Geometry and skinning checks need the original material declarations but no decoded textures.
globalThis.self = globalThis;
globalThis.createImageBitmap = async () => ({ width: 1, height: 1 });
const local = new URL('../../assets/local/standardized/', import.meta.url);
const evidence = new URL('../../.cache/standardize/body-slider-check/', import.meta.url);
const profiles = JSON.parse(await readFile(new URL('Body physique profiles.json', local), 'utf8'));
await mkdir(evidence, { recursive: true });

const models = [
  { name: 'Fixed body', url: new URL('Fixed%20body.glb', local), mesh: 'StudioBody', authored: true, upper: 2.35, lower: 2.4 },
  { name: 'Groza base', url: new URL('Groza%20base.glb', local), mesh: 'StudioBody', authored: true, upper: 2.35, lower: 2.4 },
  { name: 'Girush', url: new URL('../../assets/girush/neutral.glb', import.meta.url), mesh: 'body001', authored: false, upper: 2.65, lower: 3 },
];
const settings = {
  'Broad and muscular': { shoulders: 1, chestWidth: 1, muscularity: 1, build: 1, upperArmGirth: 1, upperLegGirth: 1 },
  'Thin legs / big hips': { hipWidth: 1, upperLegGirth: 0, lowerLegGirth: 0 },
  'Narrow waist / big hips': { build: 1, waistWidth: 0, waistDepth: 0, hipWidth: 1, seat: 1, upperLegGirth: 1 },
};
const position = (mesh, index) => mesh.localToWorld(mesh.getVertexPosition(index, new Vector3()));
const points = mesh => Array.from({ length: mesh.geometry.attributes.position.count }, (_, i) => position(mesh, i));

function edgesOf(mesh, neutral) {
  const { index } = mesh.geometry;
  const edges = new Map();
  for (let i = 0; i < index.count; i += 3) {
    for (let side = 0; side < 3; side++) {
      const a = index.getX(i + side), b = index.getX(i + (side + 1) % 3);
      const key = Math.min(a, b) * neutral.length + Math.max(a, b);
      if (edges.has(key)) continue;
      const length = neutral[a].distanceTo(neutral[b]);
      if (length >= .002) edges.set(key, { a, b, length });
    }
  }
  return [...edges.values()];
}

function maximumDifference(a, b) {
  assert.equal(a.length, b.length);
  return a.reduce((max, point, i) => Math.max(max, point.distanceTo(b[i])), 0);
}

// Use the same local joint angles on the editor rig and the reconstructed export.
function bend(root, bones) {
  bones.leftUpperArm.rotateZ(-Math.PI / 5);
  bones.leftLowerArm.rotateY(Math.PI / 3);
  bones.rightUpperLeg.rotateX(Math.PI / -6);
  bones.rightLowerLeg.rotateX(Math.PI / 4);
  bones.neck.rotateY(Math.PI / 7);
  root.updateMatrixWorld(true);
}

const failures = [];
for (const model of models) {
  const source = await readFile(model.url);
  const template = await loadCharacter(source, { physiqueProfiles: profiles });
  assert.equal(Boolean(template.bodyPhysique), model.authored, model.name);
  const appearance = { ...defaultAppearance(), ...inferFitAxes(template), base: 'imported', characterModel: model.name };
  const avatar = assembleAvatar(appearance, new Map([[model.name, template]]));
  try {
    const body = avatar.root.getObjectByName(model.mesh);
    const neutral = points(body), edges = edgesOf(body, neutral);
    avatar.setBody({ ...appearance, height: 1 });
    const tall = points(body);
    assert.ok(tall.every((point, i) => Math.abs(point.x - neutral[i].x) < .00001 &&
      Math.abs(point.z - neutral[i].z) < .00001), `${model.name} stature changed the horizontal dimensions`);
    const sole = neutral.reduce((lowest, point, i) => point.y < neutral[lowest].y ? i : lowest, 0);
    assert.ok(Math.abs(neutral[sole].y - tall[sole].y) < .00001, `${model.name} stature lifted the sole`);
    for (const [control, axis] of [['waistWidth', 'z'], ['waistDepth', 'x']]) {
      avatar.setBody({ ...appearance, [control]: 1 });
      assert.ok(points(body).every((point, i) => Math.abs(point[axis] - neutral[i][axis]) < .00001),
        `${model.name} ${control} changed ${axis}`);
    }
    for (const [label, sliderValues] of Object.entries(settings)) {
      avatar.setBody({ ...appearance, ...sliderValues });
      const shaped = points(body);
      let peak = 1, minimum = 1;
      for (const { a, b, length } of edges) {
        const ratio = shaped[a].distanceTo(shaped[b]) / length;
        peak = Math.max(peak, ratio);
        minimum = Math.min(minimum, ratio);
      }
      const limit = label === 'Broad and muscular' ? model.upper : model.lower;
      console.log(`${model.name} | ${label} | edge ratios ${minimum.toFixed(2)}x to ${peak.toFixed(2)}x`);
      if (!(peak < limit)) failures.push(`${model.name} / ${label} reached ${peak.toFixed(2)}x; limit ${limit}x`);
      if (!(minimum > .4)) failures.push(`${model.name} / ${label} compressed an edge to ${minimum.toFixed(2)}x`);
    }
    avatar.setBody(appearance);
    assert.ok(maximumDifference(neutral, points(body)) < .000001, `${model.name} reset`);
    if (!model.authored) continue;

    avatar.setBody({ ...appearance, ...BODY_PRESETS.Athletic, neckLength: .7, height: .65 });
    const face = avatar.root.getObjectByName('Circle016');
    const head = points(face);
    const edited = points(body);
    const join = [];
    for (const [headIndex, point] of head.entries()) {
      if (point.y > 1.58) continue;
      const bodyIndex = edited.findIndex(candidate => candidate.distanceToSquared(point) < 4e-12);
      if (bodyIndex >= 0) join.push([headIndex, bodyIndex]);
    }
    assert.ok(join.length >= 14, `${model.name} collar point count`);
    const exported = exportImportedCharacter(source, avatar, template);
    const filename = new URL(encodeURIComponent(model.name + ' Athletic.glb'), evidence);
    await writeFile(filename, new Uint8Array(exported));
    const validation = await validator.validateBytes(new Uint8Array(exported));
    assert.equal(validation.issues.numErrors, 0, JSON.stringify(validation.issues.messages.filter(issue => issue.severity === 0).slice(0, 4)));
    const baked = await loadCharacter(exported, { physiqueProfiles: profiles });
    assert.equal(baked.bodyPhysique, null, 'the exported edit already contains the deltas');
    const packedBody = baked.getObjectByName(model.mesh);
    const toSource = avatar.model.parent.matrixWorld.clone().invert();
    assert.ok(maximumDifference(edited.map(point => point.clone().applyMatrix4(toSource)), points(packedBody)) < .000015,
      `${model.name} exported neutral posture`);
    bend(avatar.root, avatar.bones);
    bend(baked, humanoidBones(baked));
    const posed = points(body);
    const bakedGap = maximumDifference(posed.map(point => point.clone().applyMatrix4(toSource)), points(packedBody));
    assert.ok(bakedGap < .000025, `${model.name} pose differs from its export by ${bakedGap * 1000} mm`);
    const collarGap = Math.max(...join.map(([h, b]) => position(body, b).distanceTo(position(face, h))));
    assert.ok(collarGap < .000015, `${model.name} bent mesh opened the collar by ${collarGap * 1000} mm`);
    assert.ok(maximumDifference(edited, posed) > .1, `${model.name} must visibly bend`);
    console.log(`${model.name} | arm, knee and neck pose | ${(collarGap * 1000).toFixed(3)} mm collar gap and ${(bakedGap * 1000).toFixed(3)} mm GLB deviation`);
  } finally {
    avatar.dispose();
  }
}
assert.deepEqual(failures, []);
