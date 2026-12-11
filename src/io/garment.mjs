import { Float32BufferAttribute, Group, Matrix3, Matrix4, SkinnedMesh, Uint16BufferAttribute, Vector3 } from 'three';
import { rigDefinition } from '../art/rig.mjs';

export const GARMENT_JOINTS = new Set([...rigDefinition().map(bone => bone.name), 'leftEye', 'rightEye', 'leftThumbMetacarpal', 'rightThumbMetacarpal', 'leftToes', 'rightToes', 'upperChest', ...['left','right'].flatMap(side=>['Thumb','Index','Middle','Ring','Little'].flatMap(finger=>['Proximal','Intermediate','Distal'].map(segment=>side+finger+segment)))]);

const REST_TOLERANCE = 0.002;
const LINEAR_COMPONENTS = [0, 1, 2, 4, 5, 6, 8, 9, 10];
const IDENTITY = new Matrix4();

function inverseIsValid(matrix) {
  if (!matrix?.elements.every(Number.isFinite)) return false;
  const e = matrix.elements;
  return Math.abs(matrix.determinant()) > 1e-9 &&
    Math.abs(e[3]) < 1e-5 && Math.abs(e[7]) < 1e-5 && Math.abs(e[11]) < 1e-5 && Math.abs(e[15] - 1) < 1e-5;
}

function validateMesh(mesh) {
  const skeleton = mesh.skeleton;
  if (!mesh.isSkinnedMesh || !skeleton?.bones.length) {
    throw new Error('Every garment mesh needs weights on the canonical avatar rig.');
  }
  if (mesh.morphTargetInfluences?.length) throw new Error('Garment morph targets are unsupported.');
  const position = mesh.geometry.getAttribute('position');
  const joints = mesh.geometry.getAttribute('skinIndex');
  const weights = mesh.geometry.getAttribute('skinWeight');
  if (!position || joints?.itemSize !== 4 || weights?.itemSize !== 4 ||
      joints.count !== position.count || weights.count !== position.count) {
    throw new Error('A garment needs four joint indices and weights per vertex.');
  }
  const names = new Set();
  let bindShape;
  for (const [index, bone] of skeleton.bones.entries()) {
    if (!GARMENT_JOINTS.has(bone.name) || names.has(bone.name)) {
      throw new Error(`Garment joint "${bone.name}" is not a unique canonical rig name.`);
    }
    names.add(bone.name);
    const inverse = skeleton.boneInverses[index];
    if (!inverseIsValid(inverse)) throw new Error(`Garment joint "${bone.name}" has an invalid inverse bind matrix.`);
    const jointBindShape = bone.matrixWorld.clone().multiply(inverse).multiply(mesh.bindMatrix);
    if (!inverseIsValid(jointBindShape)) throw new Error(`Garment joint "${bone.name}" has an invalid rest transform.`);
    bindShape ??= jointBindShape;
    if (jointBindShape.elements.some((value, i) => Math.abs(value - bindShape.elements[i]) > REST_TOLERANCE)) {
      throw new Error(`Garment joint "${bone.name}" must be in its template bind pose.`);
    }
  }
  return bindShape;
}

/** Verify that a decoded garment uses the canonical named skeleton in rest pose. */
export function validateGarmentSource(sourceGroup) {
  sourceGroup.updateMatrixWorld(true);
  const meshes = [];
  sourceGroup.traverse(object => {
    if (!object.isMesh) return;
    meshes.push({ mesh: object, bindShape: validateMesh(object) });
  });
  if (!meshes.length) throw new Error('The GLB does not contain a skinned garment mesh.');
  return meshes;
}

function jointTransforms(mesh, targetSkeleton, targetIndices) {
  return mesh.skeleton.bones.map((bone, index) => {
    const targetIndex = targetIndices.get(bone.name);
    if (targetIndex === undefined) return null;
    const targetInverse = targetSkeleton.boneInverses[targetIndex];
    if (!inverseIsValid(targetInverse)) throw new Error(`The avatar has no valid target bind for "${bone.name}".`);
    const targetBind = targetInverse.clone().invert();
    const restChange = targetBind.clone().multiply(bone.matrixWorld.clone().invert());
    if (LINEAR_COMPONENTS.some(i => Math.abs(restChange.elements[i] - IDENTITY.elements[i]) > REST_TOLERANCE)) {
      throw new Error(`The garment joint "${bone.name}" does not match the avatar template axes or scale.`);
    }
    const delta = targetBind.multiply(mesh.skeleton.boneInverses[index]).multiply(mesh.bindMatrix);
    return { targetIndex, delta };
  });
}

function fitMesh({ mesh, bindShape }, targetSkeleton, targetIndices) {
  const transforms = jointTransforms(mesh, targetSkeleton, targetIndices);
  const geometry = mesh.geometry.clone();
  const sourcePositions = geometry.getAttribute('position');
  const sourceJoints = geometry.getAttribute('skinIndex');
  const sourceWeights = geometry.getAttribute('skinWeight');
  const positions = new Float32Array(sourcePositions.count * 3);
  const joints = new Uint16Array(sourcePositions.count * 4);
  const weights = new Float32Array(sourcePositions.count * 4);
  const vertex = new Vector3();
  const fitted = new Vector3();
  const moved = new Vector3();
  for (let index = 0; index < sourcePositions.count; index++) {
    vertex.fromBufferAttribute(sourcePositions, index);
    if (!Number.isFinite(vertex.lengthSq())) throw new Error('A garment vertex has an invalid position.');
    fitted.set(0, 0, 0);
    let sum = 0;
    for (let component = 0; component < 4; component++) {
      const weight = sourceWeights.getComponent(index, component);
      if (!Number.isFinite(weight) || weight < 0) throw new Error('A garment vertex has invalid skin weights.');
      if (weight === 0) continue;
      const jointIndex = sourceJoints.getComponent(index, component);
      const transform = transforms[jointIndex];
      if (!transform) {
        const name = mesh.skeleton.bones[jointIndex]?.name ?? jointIndex;
        throw new Error(`A garment vertex uses joint "${name}", which this character base does not provide.`);
      }
      const offset = index * 4 + component;
      joints[offset] = transform.targetIndex;
      weights[offset] = weight;
      moved.copy(vertex).applyMatrix4(transform.delta);
      fitted.addScaledVector(moved, weight);
      sum += weight;
    }
    if (!(sum > 0) || Math.abs(sum - 1) > .02) throw new Error('Garment skin weights must add up to one per vertex.');
    fitted.divideScalar(sum).toArray(positions, index * 3);
    for (let component = 0; component < 4; component++) weights[index * 4 + component] /= sum;
  }
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(joints, 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
  geometry.getAttribute('normal')?.applyNormalMatrix(new Matrix3().getNormalMatrix(bindShape));
  geometry.getAttribute('tangent')?.transformDirection(bindShape);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  const result = new SkinnedMesh(geometry, mesh.material);
  result.name = mesh.name;
  result.frustumCulled = false;
  result.castShadow = mesh.castShadow;
  result.receiveShadow = mesh.receiveShadow;
  result.bind(targetSkeleton, IDENTITY);
  return result;
}

/** Fit canonical T-pose garment geometry into the bind space of the avatar's shared skeleton. */
export function bindGarment(sourceGroup, targetSkeleton) {
  if (!targetSkeleton?.bones?.length) throw new Error('Mount the garment on an avatar with a canonical skeleton.');
  const targetIndices = new Map(targetSkeleton.bones.map((bone, index) => [bone.name, index]));
  if (targetIndices.size !== targetSkeleton.bones.length || targetIndices.size > 65536) {
    throw new Error('The avatar skeleton has unsupported or duplicate joint names.');
  }
  const group = new Group();
  group.name = 'Custom Garment';
  for (const piece of validateGarmentSource(sourceGroup)) group.add(fitMesh(piece, targetSkeleton, targetIndices));
  return group;
}


