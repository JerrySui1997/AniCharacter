import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { BODY_DEFAULTS, BODY_GROUPS, FIT_POINTS } from '../src/body/traits.mjs';
import { createBodyShape } from '../src/body/shape.mjs';

const v = (x, y, z = 0) => new THREE.Vector3(x, y, z);
const near = (actual, expected, tolerance = 1e-5) => assert.ok(actual.distanceTo(expected) < tolerance,
  `${actual.toArray()} should be near ${expected.toArray()}`);
const worldVertex = (mesh, index) => mesh.getVertexPosition(index, v()).applyMatrix4(mesh.matrixWorld);

// Deliberately unnamed, disconnected rigid surfaces in source centimeters.
function figure(armDrop = 0) {
  const root = new THREE.Group();
  const add = (size, center) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size));
    mesh.position.copy(center);
    root.add(mesh);
    return mesh;
  };
  const segment = (a, b, width) => {
    const delta = b.clone().sub(a);
    const mesh = add([width, delta.length(), width], a.clone().lerp(b, .5));
    mesh.quaternion.setFromUnitVectors(v(0, 1), delta.normalize());
    return mesh;
  };
  const head = add([27, 36, 24], v(0, 152));
  add([10, 9, 10], v(0, 130));
  const chest = add([29, 24, 21], v(0, 114));
  add([24, 19, 16], v(0, 96));
  add([30, 18, 21], v(0, 82));
  const armEnd = 70 - armDrop * .49;
  const hands = [], shins = [];
  const fit = { neck: [0, 127, 0], head: [0, 134, 0] };
  for (const [side, sign] of [['left', 1], ['right', -1]]) {
    const shoulder = v(16 * sign, 123), wrist = v(armEnd * sign, 123 - armDrop);
    const elbow = shoulder.clone().lerp(wrist, .52);
    segment(shoulder, elbow, 8);
    segment(elbow, wrist, 6);
    hands.push(add([9, 5, 4], wrist.clone().add(v(3 * sign, 0))));
    const hip = v(8 * sign, 79), knee = v(8.7 * sign, 43), ankle = v(9 * sign, 6);
    segment(hip, knee, 12);
    shins.push(segment(knee, ankle, 8));
    add([10, 7, 18], v(9 * sign, 3.5, 3));
    Object.assign(fit, Object.fromEntries(Object.entries({UpperArm: shoulder, LowerArm: elbow, Hand: wrist,
      UpperLeg: hip, LowerLeg: knee, Foot: ankle}).map(([key, p]) => [side + key, p.toArray()])));
  }
  root.updateMatrixWorld(true);
  return { root, head, chest, hands, shins, fit };
}

test('the same regional controls deform unnamed T- and A-pose meshes in their own units', () => {
  for (const drop of [0, 37]) {
    const { root, chest, head, hands } = figure(drop);
    const baseHand = worldVertex(hands[0], 0), baseChest = worldVertex(chest, 0), baseHead = worldVertex(head, 0);
    const body = createBodyShape(root);
    assert.deepEqual(Object.keys(body.landmarks).sort(), Object.keys(FIT_POINTS).sort());
    assert.ok(body.landmarks.leftHand[1] < body.landmarks.leftUpperArm[1] - drop * .5 + 5);
    body.apply({ lowerArmLength: 1 });
    assert.ok(worldVertex(hands[0], 0).x > baseHand.x + 2);
    if (drop) assert.ok(worldVertex(hands[0], 0).y < baseHand.y - 1);
    near(worldVertex(chest, 0), baseChest);
    near(worldVertex(head, 0), baseHead);
    body.apply({ chestWidth: 1 });
    assert.ok(worldVertex(chest, 0).x > baseChest.x + 1);
    near(worldVertex(head, 0), baseHead);
    body.apply({});
    near(worldVertex(hands[0], 0), baseHand);
  }
});

test('fitting, mass, limb length and floor-anchored stature work on transformed objects', () => {
  const { root, chest, head, shins, fit } = figure(22);
  root.position.set(120, -7, 60);
  root.scale.setScalar(.73);
  root.rotation.y = .45;
  root.updateMatrixWorld(true);
  for (const id of Object.keys(fit)) fit[id] = root.localToWorld(v(...fit[id])).toArray();
  const body = createBodyShape(root, { fit });
  assert.deepEqual(body.landmarks, fit);
  const sole = root.localToWorld(v(9, 0, 8));
  const hip = v(...fit.leftUpperLeg), headPivot = v(...fit.head), foot = v(...fit.leftFoot);
  const headBefore = worldVertex(head, 0), chestBefore = worldVertex(chest, 0), shinBefore = worldVertex(shins[0], 0);
  body.apply({ upperLegLength: 1, lowerLegLength: 1 });
  assert.ok(body.point(hip, 'leftUpperLeg').y > hip.y + 6);
  assert.ok(body.point(headPivot, 'head').y > headPivot.y + 6);
  assert.ok(Math.abs(body.point(foot, 'leftFoot').y - foot.y) < .01);
  body.apply({ build: 1 });
  assert.ok(worldVertex(chest, 0).distanceTo(chestBefore) > 1.5);
  assert.ok(worldVertex(shins[0], 0).distanceTo(shinBefore) > .5);
  body.apply({ height: 1 });
  assert.ok(worldVertex(head, 0).y > headBefore.y + 12);
  assert.ok(Math.abs(body.point(sole, 'leftFoot').y - sole.y) < .01);
  const edited = worldVertex(head, 0);
  body.apply({ height: .8, waistWidth: .9 });
  body.apply({ height: 1 });
  near(worldVertex(head, 0), edited);
});

test('Height moves the skull and joints vertically while preserving head size and planted feet', () => {
  const { root, head, fit } = figure(24);
  const body = createBodyShape(root, { fit });
  const headSize = () => new THREE.Box3().setFromObject(head, true).getSize(v());
  const original = headSize();
  const sole = v(9, 0, 8), knee = v(...fit.leftLowerLeg), hip = v(...fit.leftUpperLeg);
  for (const [height, direction] of [[0, -1], [1, 1]]) {
    body.apply({ height });
    near(headSize(), original, .02);
    near(body.point(sole, 'leftFoot'), sole);
    const editedKnee = body.point(knee, 'leftLowerLeg');
    const editedHip = body.point(hip, 'leftUpperLeg');
    assert.ok(direction * (editedKnee.y - knee.y) > 4);
    assert.ok(direction * (editedHip.y - hip.y) > 8);
    near(editedKnee, v(knee.x, editedKnee.y, knee.z));
    near(editedHip, v(hip.x, editedHip.y, hip.z));
  }
});

test('waist width and waist depth change different axes at the fitted waist section', () => {
  const { root, fit } = figure();
  const body = createBodyShape(root, { fit });
  const waist = v(11, 96, 8);
  body.apply({ waistWidth: 1 });
  const wide = body.point(waist, 'spine');
  near(wide, v(wide.x, waist.y, waist.z));
  assert.ok(wide.x > waist.x + 2);
  body.apply({ waistDepth: 1 });
  const deep = body.point(waist, 'spine');
  near(deep, v(waist.x, waist.y, deep.z));
  assert.ok(deep.z > waist.z + 1.5);
});

test('skinned, rigid child and relative morphs share the edited rest pose and restore exactly', () => {
  const { root, fit } = figure();
  const bones = {};
  const joint = (key, parent) => {
    const b = new THREE.Bone();
    b.name = `joint_${Object.keys(bones).length}`;
    b.position.copy(v(...fit[key]));
    if (parent) b.position.sub(v(...fit[parent]));
    (bones[parent] || root).add(b);
    return bones[key] = b;
  };
  joint('neck'); joint('head', 'neck'); joint('leftUpperArm'); joint('leftLowerArm', 'leftUpperArm');
  joint('leftHand', 'leftLowerArm');
  const tip = new THREE.Bone(); tip.name = 'unmappedDigits'; tip.position.set(5, 0, 0); bones.leftHand.add(tip);
  const pin = new THREE.Mesh(new THREE.BoxGeometry(3, 2, 2)); pin.name = 'Hair pin';
  bones.head.add(pin); pin.position.set(8, 19, 7);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([70, 123, 0, 75, 122, 0, 74, 123, 2], 3));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([1,0,0,0,1,0,0,0,1,0,0,0], 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1,0,0,0,1,0,0,0,1,0,0,0], 4));
  g.computeVertexNormals();
  g.morphTargetsRelative = true;
  g.morphAttributes.position = [new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 2, 0, 0], 3)];
  const mesh = new THREE.SkinnedMesh(g);
  root.add(mesh); mesh.position.set(-8, 1, 0); mesh.rotation.y = .2;
  root.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton([bones.leftLowerArm, bones.leftHand, tip]);
  // Attached glTF skin: node and inverse bind transforms deliberately differ.
  mesh.bind(skeleton, new THREE.Matrix4()); root.updateMatrixWorld(true);
  const source = Array.from(g.attributes.position.array), sourceDelta = Array.from(g.morphAttributes.position[0].array);
  const sourceInverses = skeleton.boneInverses.map(m => m.toArray());
  const before = [0,1,2].map(i => worldVertex(mesh, i));
  const beforeHand = bones.leftHand.getWorldPosition(v()), beforeTip = tip.getWorldPosition(v()), beforePin = worldVertex(pin, 0);
  const body = createBodyShape(root, { bones, fit });
  body.apply({ upperArmLength: 1, lowerArmLength: .8, handSize: 1, neckLength: 1, headSize: 1 });
  near(bones.leftHand.getWorldPosition(v()), body.point(beforeHand, 'leftHand'));
  near(tip.getWorldPosition(v()), body.point(beforeTip, 'leftHand'));
  near(worldVertex(pin, 0), body.point(beforePin, 'head'));
  before.forEach((p, i) => near(worldVertex(mesh, i), body.point(p, 'leftHand')));
  mesh.morphTargetInfluences[0] = 1;
  near(worldVertex(mesh, 1), body.point(before[1].clone().add(v(1, 0)), 'leftHand'));
  mesh.morphTargetInfluences[0] = 0;
  assert.notDeepEqual(skeleton.boneInverses.map(m => m.toArray()), sourceInverses);
  bones.leftHand.rotation.z = .4; root.updateMatrixWorld(true);
  assert.ok(worldVertex(mesh, 1).distanceTo(body.point(before[1], 'leftHand')) > 1);
  bones.leftHand.quaternion.identity(); root.updateMatrixWorld(true);
  body.apply({});
  assert.deepEqual(Array.from(g.attributes.position.array), source);
  assert.deepEqual(Array.from(g.morphAttributes.position[0].array), sourceDelta);
  assert.deepEqual(skeleton.boneInverses.map(m => m.toArray()), sourceInverses);
  near(bones.leftHand.getWorldPosition(v()), beforeHand);
});

test('every listed control changes its own anatomical measurement', () => {
  const { root, fit } = figure(12);
  const body = createBodyShape(root, { fit });
  const samples = {
    height: [0,165,0,'head'], build: [15,113,6,'chest'], muscularity:[28,120,5,'leftUpperArm'], headSize: [10,155,3,'head'],
    neckLength: [0,145,0,'head'], neckWidth:[4,130,1,'neck'], torsoLength: [0,123,0,'chest'],
    shoulders:[16,123,0,'leftUpperArm'], shoulderSlope:[16,123,0,'leftUpperArm'],
    chestWidth:[14,113,2,'chest'], chestDepth:[5,113,9,'chest'], chestProjection:[5,113,9,'chest'],
    waistWidth:[11,96,0,'spine'], waistDepth:[3,96,8,'spine'], belly:[2,95,9,'hips'], hipWidth:[14,82,1,'hips'], seat:[3,80,-9,'hips'],
    upperArmLength:[40,117,0,'leftLowerArm'], lowerArmLength:[65,111,0,'leftHand'],
    upperArmGirth:[27,120,5,'leftUpperArm'], lowerArmGirth:[53,113,4,'leftLowerArm'],
    wristGirth:[64,111,3,'leftHand'], handSize:[70,110,1,'leftHand'],
    upperLegLength:[8,79,0,'leftUpperLeg'], lowerLegLength:[8.7,43,0,'leftLowerLeg'],
    upperLegGirth:[14,65,1,'leftUpperLeg'], lowerLegGirth:[13,27,2,'leftLowerLeg'],
    ankleGirth:[12,6,1,'leftFoot'], footSize:[12,4,11,'leftFoot'], footLength:[12,4,11,'leftFoot'], footWidth:[12,4,11,'leftFoot'],
  };
  assert.deepEqual(Object.keys(samples).sort(), Object.keys(BODY_DEFAULTS).sort());
  assert.deepEqual(Object.keys(Object.assign({}, ...Object.values(BODY_GROUPS))).sort(), Object.keys(samples).sort());
  for (const [id, [x,y,z,role]] of Object.entries(samples)) {
    body.apply({ [id]: 1 });
    assert.ok(body.point(v(x,y,z), role).distanceTo(v(x,y,z)) > .45, id);
  }
});

test('absolute morph targets follow a detached, blended skin whose displayed rest differs from bind pose', () => {
  const { root, fit } = figure();
  const bones = {}, parent = new THREE.Group(); root.add(parent);
  parent.position.set(2, .5, -1);
  for (const key of ['leftUpperArm', 'leftLowerArm']) {
    const b = new THREE.Bone(); b.name = 'aux_' + key;
    const previous = bones.leftUpperArm;
    b.position.copy(v(...fit[key])).sub(previous ? v(...fit.leftUpperArm) : parent.position);
    (previous || parent).add(b); bones[key] = b;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([30,122,3, 45,125,4, 52,120,2],3));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0,1,0,0, 0,1,0,0, 0,1,0,0],4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute([.8,.2,0,0, .39,.61,0,0, .14,.86,0,0],4));
  g.computeVertexNormals();
  g.setAttribute('tangent', new THREE.Float32BufferAttribute([1,0,0,-1, 1,0,0,-1, 1,0,0,-1],4));
  g.morphAttributes.position = [new THREE.Float32BufferAttribute([30,122,3, 44,126,5, 52,121,3],3)];
  g.morphAttributes.normal = [g.attributes.normal.clone()];
  const mesh = new THREE.SkinnedMesh(g);
  root.add(mesh); mesh.position.set(-3,.7,.4); mesh.rotation.y = .08;
  mesh.bindMode = THREE.DetachedBindMode;
  root.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(Object.values(bones)), mesh.matrixWorld.clone());
  bones.leftUpperArm.rotation.x = .14; bones.leftLowerArm.rotation.y = -.22;
  root.updateMatrixWorld(true);
  const originalNormals = g.attributes.normal, originalTangents = g.attributes.tangent, originalTarget = g.morphAttributes.position[0];
  const before = [0,1,2].map(i => worldVertex(mesh, i));
  mesh.morphTargetInfluences[0] = 1;
  const beforeTarget = [0,1,2].map(i => worldVertex(mesh, i));
  mesh.morphTargetInfluences[0] = 0;
  const body = createBodyShape(root, { bones, fit });
  body.apply({ shoulders:.83, upperArmLength:1, lowerArmGirth:.34, height:.62 });
  before.forEach((p, i) => near(worldVertex(mesh, i), body.point(p, 'leftUpperArm'), 2e-5));
  mesh.morphTargetInfluences[0] = 1;
  beforeTarget.forEach((p, i) => near(worldVertex(mesh, i), body.point(p, 'leftUpperArm'), 2e-5));
  assert.ok(Math.abs(v().fromBufferAttribute(g.attributes.normal, 1).length()-1) < 1e-5);
  assert.equal(g.attributes.tangent.getW(1), -1);
  body.apply({});
  assert.equal(g.attributes.normal, originalNormals);
  assert.equal(g.attributes.tangent, originalTangents);
  assert.equal(g.morphAttributes.position[0], originalTarget);
  beforeTarget.forEach((p, i) => near(worldVertex(mesh, i), p));
});

test('loose hair follows the skull while a fitted garment follows the underlying torso', () => {
  const { root, fit } = figure();
  const skirt = new THREE.Mesh(new THREE.BoxGeometry(30,16,20));
  skirt.position.set(0,82,0); root.add(skirt);
  const lock = new THREE.Mesh(new THREE.BoxGeometry(3,58,2));
  lock.material.name = 'long hair'; lock.position.set(12,115,-11); root.add(lock);
  root.updateMatrixWorld(true);
  const baseHair = worldVertex(lock, 2), baseSkirt = worldVertex(skirt, 0);
  const body = createBodyShape(root, { fit });
  body.apply({ hipWidth:1, belly:1 });
  near(worldVertex(lock, 2), baseHair);
  assert.ok(worldVertex(skirt, 0).distanceTo(baseSkirt) > .9);
  body.apply({ headSize:1, neckLength:1 });
  near(worldVertex(lock, 2), body.point(baseHair, 'head'));
  near(worldVertex(skirt, 0), baseSkirt);
  const front = v(3,96,10), rear = v(3,96,-10);
  body.apply({ belly:1 });
  assert.ok(body.point(front, 'hips').z > front.z + 1);
  near(body.point(rear, 'hips'), rear);
  body.apply({ seat:1 });
  assert.ok(body.point(v(3,80,-10),'hips').z < -11);
  near(body.point(v(3,80,10),'hips'), v(3,80,10));
});

test('an anonymous foot chain below a known pelvis uses the fitted leg in a partially mapped rig', () => {
  const { root, fit } = figure();
  const hips = new THREE.Bone(), arm = new THREE.Bone(), unknown = new THREE.Bone();
  hips.name = 'hips'; hips.position.set(0,80,0);
  arm.name = 'upper_joint'; arm.position.copy(v(...fit.leftUpperArm));
  unknown.name = 'bone_0047'; unknown.position.set(9,-74,0);
  root.add(hips, arm); hips.add(unknown);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([10,3,11, 14,4,9, 11,1,12], 3));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(12), 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1,0,0,0, 1,0,0,0, 1,0,0,0], 4));
  const shoe = new THREE.SkinnedMesh(g); root.add(shoe); root.updateMatrixWorld(true);
  shoe.bind(new THREE.Skeleton([unknown]));
  const initial = worldVertex(shoe, 0);
  const body = createBodyShape(root, { bones:{ hips, leftUpperArm:arm }, fit });
  body.apply({ footSize:1 });
  assert.ok(worldVertex(shoe, 0).z > initial.z + 2);
  near(worldVertex(shoe, 0), body.point(initial));
});

test('the unrigged fit follows a short torso and oversized head on a single unnamed surface', () => {
  const { root, head } = figure();
  const oldY = [0, 6, 43, 79, 123, 127, 134, 170], newY = [0, 6, 28, 55, 95, 99, 105, 170];
  const remap = y => {
    let i = 0;
    while (i < oldY.length-2 && y > oldY[i+1]) i++;
    return newY[i] + (newY[i+1]-newY[i]) * ((y-oldY[i])/(oldY[i+1]-oldY[i]));
  };
  const packed = [], point = v();
  for (const mesh of root.children) {
    const g = mesh.geometry.toNonIndexed();
    for (let i = 0; i < g.attributes.position.count; i++) {
      point.fromBufferAttribute(g.attributes.position, i).applyMatrix4(mesh.matrixWorld);
      packed.push(point.x * (mesh === head ? 1.85 : 1), remap(point.y), point.z);
    }
  }
  const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(packed,3));
  const mesh = new THREE.Mesh(g), body = createBodyShape(mesh);
  assert.ok(Math.abs(body.landmarks.head[1] - 105) < 8, `skull base ${body.landmarks.head[1]}`);
  assert.ok(Math.abs(body.landmarks.neck[1] - 99) < 8, `neck ${body.landmarks.neck[1]}`);
  assert.ok(Math.abs(body.landmarks.leftUpperLeg[1] - 55) < 10, `hip ${body.landmarks.leftUpperLeg[1]}`);
  const shoulder = v(...body.landmarks.leftUpperArm), hand = v(...body.landmarks.leftHand);
  assert.ok(Math.abs(shoulder.y - 95) < 5 && Math.abs(hand.y - 95) < 5);
});

test('muscle volume, shoulder slope, chest projection and waist depth operate independently', () => {
  const { root, fit } = figure();
  const body = createBodyShape(root, { fit });
  const change = (p,role) => body.point(p,role).sub(p);
  body.apply({ muscularity:1 });
  for (const [p,role] of [[v(30,123,6),'leftUpperArm'],[v(15,66,3),'leftUpperLeg'],[v(14,29,2),'leftLowerLeg'],[v(13,114,9),'chest']]) {
    assert.ok(change(p,role).length() > 1, role);
  }
  near(change(v(11,95,8),'spine'), v(0,0,0));
  near(change(v(17,4,10),'leftFoot'), v(0,0,0));
  body.apply({ shoulderSlope:1 });
  const shoulder = v(...fit.leftUpperArm), hand = v(...fit.leftHand);
  const shoulderChange = change(shoulder,'leftUpperArm'), wristChange = change(hand,'leftHand');
  assert.ok(shoulderChange.y < -2);
  near(shoulderChange,wristChange);
  assert.ok(Math.abs(shoulderChange.x)+Math.abs(shoulderChange.z) < 1e-5);
  near(change(v(0,124,0),'neck'),v(0,0,0));
  body.apply({ chestProjection:1 });
  const front = change(v(8,114,10),'chest');
  assert.ok(front.z > 2 && Math.abs(front.x)+Math.abs(front.y) < .0001);
  near(change(v(8,114,-10),'chest'),v(0,0,0));
  near(change(v(8,93,9),'spine'),v(0,0,0));
  body.apply({ waistDepth:1 });
  const waist = change(v(8,96,9),'spine'), back = change(v(8,96,-9),'spine');
  assert.ok(waist.z > 2 && back.z < -2 && Math.abs(waist.x) < .0001);
  near(change(v(8,120,9),'chest'),v(0,0,0));
});

test('wrist and ankle girth stay at the joints, foot length and width follow the toe axis', () => {
  const { root, fit } = figure();
  const toe = new THREE.Bone(); toe.position.set(15,3,10); root.add(toe);
  const body = createBodyShape(root, { bones:{leftToes:toe}, fit });
  const change = (p,role) => body.point(p,role).sub(p);
  body.apply({ wristGirth:1, ankleGirth:1 });
  assert.ok(change(v(70,126,2),'leftHand').length() > .85);
  assert.ok(change(v(12,6,2),'leftFoot').length() > .85);
  near(change(v(43,126,3),'leftLowerArm'),v(0,0,0));
  near(change(v(82,125,1),'leftHand'),v(0,0,0));
  near(change(v(13,26,3),'leftLowerLeg'),v(0,0,0));
  near(change(v(10,4,15),'leftFoot'),v(0,0,0));
  const ankle = v(...fit.leftFoot), forward = v(6,0,10).normalize(), across = v(forward.z,0,-forward.x);
  const corner = ankle.clone().addScaledVector(forward,12).addScaledVector(across,4); corner.y -= 3;
  body.apply({ footLength:1 });
  const longer = change(corner,'leftFoot');
  assert.ok(longer.dot(forward)>2 && Math.abs(longer.dot(across))+Math.abs(longer.y)<.0001);
  body.apply({ footWidth:1 });
  const wider = change(corner,'leftFoot');
  assert.ok(wider.dot(across)>1 && Math.abs(wider.dot(forward))+Math.abs(wider.y)<.0001);
  near(change(v(10,36,3),'leftLowerLeg'),v(0,0,0));
});
