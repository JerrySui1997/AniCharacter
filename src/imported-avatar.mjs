import { createStandardHair } from './standard-hair.mjs';
import { bindFaceFeatures } from './face/standard.mjs';
import { bindFacePaint } from './face/standard-paint.mjs';
import { standardIdentityInfo, applyStandardIdentity, applyStandardExpressions } from './standard-identity.mjs';
import { Box3, Group, Matrix4, Skeleton, Vector3 } from 'three';
import { clone } from 'three/addons/utils/SkeletonUtils.js';

const central = {
  hips: ['hips', 'pelvis', '下半身'], spine: ['spine', 'spine1', '上半身'],
  chest: ['chest', 'spine2', '上半身2'], neck: ['neck', 'neck1', '首'], head: ['head', '頭'],
};
const limbs = {
  Shoulder: ['shoulder', 'clavicle', 'collar', '肩'],
  UpperArm: ['upperarm', 'arm', '腕'], LowerArm: ['lowerarm', 'forearm', 'elbow', 'ひじ', '肘'],
  Hand: ['hand', 'wrist', '手首'], UpperLeg: ['upperleg', 'upleg', 'thigh', '足'],
  LowerLeg: ['lowerleg', 'leg', 'shin', 'calf', 'knee', 'ひざ', '膝'],
  Foot: ['foot', 'ankle', '足首'], Toes: ['toe', 'toebase', 'つま先'], Eye: ['eye', '目'],
};
const centralNames = new Map(Object.entries(central).flatMap(([role, names]) => names.map(name => [name, role])));
const limbNames = new Map(Object.entries(limbs).flatMap(([role, names]) => names.map(name => [name, role])));

function roleFromName(source) {
  let name = source.normalize('NFKC').toLowerCase().split(':').at(-1)
    .replace(/^(?:mixamorig\d*|cc[_ -]*base|j[_ -]*bip|bip\d*|def)[_. -]*/, '');
  let side;
  if (/left|左|(?:^|[_. -])l(?:[_. -]|$)/.test(name)) side = 'left';
  else if (/right|右|(?:^|[_. -])r(?:[_. -]|$)/.test(name)) side = 'right';
  if (side) {
    name = name.replace(/left|right|左|右/g, '').replace(/(?:^|[_. -])[lr](?=[_. -]|$)/g, '').replace(/[_. -]/g, '');
    const limb = limbNames.get(name);
    return limb && side + limb;
  }
  const compact = name.replace(/^c[_. -]/, '').replace(/[_. -]/g, '');
  const center = centralNames.get(compact);
  if (center) return center;
  // Some exporters remove Blender's punctuation before serializing a name.
  for (const [marker, label] of [['l','left'],['r','right']]) {
    const part = compact.endsWith(marker) ? compact.slice(0,-1) : compact.startsWith(marker) ? compact.slice(1) : '';
    if (limbNames.has(part)) return label + limbNames.get(part);
  }
}

/** Prefer explicit humanoid definitions and fall back to common DCC and MMD bone names. */
export function humanoidBones(root) {
  const result = Object.create(null);
  root.traverse(bone => {
    if (!bone.isBone) return;
    const explicit = bone.userData.humanoidBone;
    if (explicit) result[explicit] = bone;
    else {
      const role = [bone.userData.originalName,bone.userData.name,bone.userData.mmd?.english,bone.name]
        .filter(name => typeof name === 'string').map(roleFromName).find(Boolean);
      if (role && !result[role]) result[role] = bone;
    }
  });
  return result;
}

const axisVectors = {
  X: [1,0,0], Y: [0,1,0], Z: [0,0,1], '-X': [-1,0,0], '-Y': [0,-1,0], '-Z': [0,0,-1],
};
function closestAxis(direction, exclude = '') {
  let closest, best = -Infinity;
  for (const [name, vector] of Object.entries(axisVectors)) {
    if (name.at(-1) === exclude.at(-1)) continue;
    const dot = direction.x * vector[0] + direction.y * vector[1] + direction.z * vector[2];
    if (dot > best) { closest = name; best = dot; }
  }
  return closest;
}

const sourceBounds = new WeakMap();
function boundsOf(template) {
  if (!sourceBounds.has(template)) {
    template.updateMatrixWorld(true);
    sourceBounds.set(template, new Box3().setFromObject(template, true));
  }
  return sourceBounds.get(template);
}

/** Infer the viewing axes without changing the artist's rest transforms or units. */
export function inferFitAxes(template) {
  template.updateMatrixWorld(true);
  const bones = humanoidBones(template);
  const left = bones.leftUpperArm ?? bones.leftUpperLeg, right = bones.rightUpperArm ?? bones.rightUpperLeg;
  const low = bones.hips ?? bones.spine ?? bones.leftUpperLeg;
  if (!bones.head || !low || !left || !right) {
    const size = boundsOf(template).getSize(new Vector3());
    if (size.y < .30 * size.z && size.z > .55 * size.x) return { fitUp: 'Z', fitFront: '-Y' };
    return { fitUp: 'Y', fitFront: 'Z' };
  }
  const direction = (a, b) => a.getWorldPosition(new Vector3()).sub(b.getWorldPosition(new Vector3()));
  const up = direction(bones.head, low), front = direction(left, right).cross(up);
  if (up.lengthSq() < 1e-14 || front.lengthSq() < 1e-14) return { fitUp: 'Y', fitFront: 'Z' };
  const fitUp = closestAxis(up);
  return { fitUp, fitFront: closestAxis(front, fitUp) };
}

/** Map source axes and units into the upright editor view. Saved model data stays in source space. */
export function sourceToDisplay(template, upAxis, frontAxis) {
  const up = new Vector3(...axisVectors[upAxis]), front = new Vector3(...axisVectors[frontAxis]);
  const rotation = new Matrix4().makeBasis(new Vector3().crossVectors(up, front), up, front).transpose();
  const bounds = boundsOf(template).clone().applyMatrix4(rotation);
  const size = bounds.getSize(new Vector3());
  if (bounds.isEmpty() || !Number.isFinite(size.lengthSq()) || size.lengthSq() === 0) {
    throw new Error('The model has no measurable geometry.');
  }
  const scale = 1.7 / (size.y > size.length() * .001 ? size.y : size.length());
  const center = bounds.getCenter(new Vector3());
  return rotation.scale(new Vector3(scale,scale,scale)).setPosition(-center.x * scale, -bounds.min.y * scale, -center.z * scale);
}

/** Make an editable instance in display meters, retaining the source node hierarchy for export. */
export function createImportedAvatar(p, template) {
  if (!template) throw new Error('The imported character source is missing from this cast.');
  const model = clone(template);
  const originalMesh = [];
  template.traverse(object => { if (object.isMesh) originalMesh.push(object); });
  const root = new Group();
  const wrapper = new Group();
  wrapper.matrixAutoUpdate = false;
  wrapper.matrix.copy(sourceToDisplay(template, p.fitUp ?? 'Y', p.fitFront ?? 'Z'));
  wrapper.add(model);
  root.add(wrapper);
  root.updateMatrixWorld(true);
  const toDisplay = wrapper.matrixWorld, toSource = toDisplay.clone().invert();
  const skeletons = new Map(), geometry = [], sourceNodes = new Map(), sourceMeshes = new Map();
  let triangles = 0;
  model.traverse(object => {
    if (Number.isInteger(object.userData.sourceNode) && !sourceNodes.has(object.userData.sourceNode)) {
      sourceNodes.set(object.userData.sourceNode, { object, translation: object.position.clone() });
    }
    if (!object.isMesh) return;
    const source = originalMesh[geometry.length];
    sourceMeshes.set(object,source);
    object.geometry = object.geometry.clone();
    geometry.push(object.geometry);
    object.frustumCulled = false;
    triangles += (object.geometry.index?.count ?? object.geometry.attributes.position.count) / 3;
    if (!object.isSkinnedMesh) return;
    let skeleton = skeletons.get(source.skeleton);
    if (!skeleton) {
      skeleton = new Skeleton(object.skeleton.bones, source.skeleton.boneInverses.map(matrix => matrix.clone().multiply(toSource)));
      skeletons.set(source.skeleton, skeleton);
    }
    object.bind(skeleton, new Matrix4().multiplyMatrices(toDisplay, source.bindMatrix));
  });
  const standard = standardIdentityInfo(template);
  const { aniStandard, aniBody } = template.userData.sourceAsset?.extras ?? {};
  const profile = template.bodyPhysique;
  const physiqueMesh = profile && [...sourceMeshes.keys()].find(mesh =>
    mesh.userData.sourceNode === profile.node && mesh.userData.sourcePrimitive === profile.primitive);
  let faceSkin, bodySkin;
  if (standard && aniStandard.headNode && aniBody?.meshNode) {
    for (const mesh of sourceMeshes.keys()) {
      if (!mesh.isSkinnedMesh) continue;
      const nodeName = sourceNodes.get(mesh.userData.sourceNode)?.object.userData.name;
      if (nodeName === aniStandard.headNode && mesh.material.name === 'Face') faceSkin = mesh;
      if (nodeName === aniBody.meshNode) bodySkin = mesh;
    }
  }
  const standardHair = createStandardHair(model, template.userData.sourceAsset, p.standardHair);
  const features = bindFaceFeatures(model, template.standardFace);
  const facePaint=template.standardFace && bindFacePaint(sourceMeshes,template.standardFace.node,bodySkin);
  const stockPaint={};
  const setFaceShape = params => {
    if (standard) applyStandardIdentity(model, params.identityWeights ?? standard.initial, standard.names);
    features?.set(params.faceFeatures ?? template.standardFace.initial,params.faceAsymmetry ?? template.standardFace.initialAsymmetry);
  };
  const setIdentity = params => {
    setFaceShape(params);
    facePaint?.set(params.facePaint ?? template.facePaintInitial ?? stockPaint);
    standardHair?.set(params.standardHair);
  };
  setIdentity(p);
  const preview = (pose, expressions = {}) => {
    if(standard) applyStandardExpressions(model,expressions,standard.expressions,standard.correctives,standard.eyelids);
    features?.updatePose();
    root.updateMatrixWorld(true);
    for (const skeleton of skeletons.values()) skeleton.update();
  };
  preview();
  return {
    root, model, sourceNodes, sourceMeshes, bones: humanoidBones(model),
    skinJoin: faceSkin && bodySkin ? { face: faceSkin, body: bodySkin } : null,
    physique: physiqueMesh ? { mesh: physiqueMesh, targets: profile.targets, fallback: profile.fallback } : null,
    skeleton: skeletons.values().next().value, jointCount: new Set([...skeletons.values()].flatMap(s => s.bones)).size,
    triangles: Math.round(triangles), preview, setIdentity, setFaceShape, standard, standardHair, facePaint,
    dispose() {
      root.removeFromParent();
      facePaint?.dispose();
      for (const g of geometry) g.dispose();
      for (const skeleton of skeletons.values()) skeleton.dispose();
    },
  };
}
