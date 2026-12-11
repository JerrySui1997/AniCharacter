import { Matrix4, Vector3 } from 'three';
import { createField, roleIndex, WEIGHT_COUNT } from './field.mjs';
import { findLandmarks } from './landmarks.mjs';
import { captureSurface, editSurface } from './surface.mjs';
import { activePhysiqueTargets } from './physique.mjs';

/** Capture a neutral humanoid in world space and edit its mesh, morphs and joint pivots together. */
export function createBodyShape(root, { bones = {}, fit = {}, nativeShoulders = false, skinJoin, physique } = {}) {
  root.updateWorldMatrix(true, true);
  // SkinnedMesh updates its attached bind inverse in this override.
  root.updateMatrixWorld(true);
  const joints = new Map(), named = Object.create(null), semantic = new Map(), skeletons = new Map(), surfaces = [];
  root.traverse(node => {
    if (node.isBone) {
      named[node.name] = node;
      joints.set(node, { world: new Vector3().setFromMatrixPosition(node.matrixWorld), local: node.position.clone(), matrix: node.matrix.clone() });
    }
  });
  Object.assign(named, bones);
  for (const [name, bone] of Object.entries(named)) {
    const role = roleIndex(name);
    if (role >= 0 && bone?.isBone) semantic.set(bone, role);
  }
  const roles = new Map();
  function boneRole(bone) {
    if (roles.has(bone)) return roles.get(bone);
    for (let node = bone; node; node = node.parent) {
      if (!node.isBone) continue;
      const role = semantic.get(node) ?? roleIndex(node.name);
      if (role >= 0) {
        // Unknown branches under a central joint can be unmapped limbs. Fingers and hair inherit their local region.
        const resolved = node !== bone && (role === roleIndex('torso') || role === roleIndex('neck')) ? -1 : role;
        roles.set(bone, resolved);
        return resolved;
      }
    }
    roles.set(bone, -1);
    return -1;
  }
  const hasLimbMapping = [...semantic.values()].some(role => role >= roleIndex('leftUpperArm'));
  let joinedFace;
  root.traverse(mesh => {
    if (!mesh.isMesh || !mesh.geometry?.attributes.position) return;
    let skin;
    if (mesh.isSkinnedMesh && mesh.geometry.attributes.skinIndex && mesh.geometry.attributes.skinWeight) {
      const skeleton = mesh.skeleton;
      if (!skeletons.has(skeleton)) {
        const original = skeleton.boneInverses;
        const offsets = skeleton.bones.map((bone, i) => new Matrix4().multiplyMatrices(bone.matrixWorld, original[i]));
        skeletons.set(skeleton, { skeleton, original, offsets, edited: original.map(m => m.clone()),
          roles: skeleton.bones.map(bone => {
            const role = boneRole(bone);
            // A single root/hips weight provides no anatomical segmentation of the surface.
            return !hasLimbMapping && role === roleIndex('torso') ? -1 : role;
          }) });
      }
      skin = skeletons.get(skeleton);
    }
    const surface = captureSurface(mesh, skin, boneRole);
    if (!surface) return;
    if (mesh === skinJoin?.face || mesh === skinJoin?.body) {
      // The face includes the upper neck. Its rim uses the same deformation as the torso.
      surface.joinedSkin = true;
      surface.hint = -1;
      surface.materialHints = null;
      if (mesh === skinJoin.face) joinedFace = surface;
    }
    surfaces.push(surface);
  });
  const frame = findLandmarks(surfaces, named, fit);
  const weights = new Float32Array(WEIGHT_COUNT), p = new Vector3(), mapped = new Vector3(), inverseParent = new Matrix4();
  let skinBase = Infinity;
  if (joinedFace) {
    for (let i = 0; i < joinedFace.world.length; i += 3) {
      skinBase = Math.min(skinBase, p.fromArray(joinedFace.world, i).applyMatrix4(frame.toUnit).y);
    }
  }
  const physiqueSurface = physique && surfaces.find(surface => surface.mesh === physique.mesh);
  const field = createField(frame, nativeShoulders, skinBase, Boolean(physiqueSurface));
  const genericField = physiqueSurface ? createField(frame, nativeShoulders, skinBase) : field;
  const fallback = physiqueSurface && physique.fallback && { field: genericField, weights: physique.fallback };
  function mapWorld(position, role, out) {
    if (field.neutral) return out.copy(position);
    p.copy(position).applyMatrix4(frame.toUnit);
    weights.fill(0);
    field.addWeights(p, role, weights);
    return field.map(p, weights, 0, out).applyMatrix4(frame.toWorld);
  }
  function apply(appearance = {}) {
    if (!field.configure(appearance)) return;
    if (genericField !== field) genericField.configure(appearance);
    root.traverse(node => {
      const before = joints.get(node);
      if (before) {
        if (field.neutral) {
          node.position.copy(before.local);
          if (!node.matrixAutoUpdate) node.matrix.copy(before.matrix);
        } else {
          mapWorld(before.world, boneRole(node), mapped);
          if (node.parent) mapped.applyMatrix4(inverseParent.copy(node.parent.matrixWorld).invert());
          node.position.copy(mapped);
          if (!node.matrixAutoUpdate) node.matrix.setPosition(mapped);
        }
      }
      node.updateWorldMatrix(false, false);
    });
    root.updateMatrixWorld(true);
    for (const { skeleton, original, edited, offsets } of skeletons.values()) {
      if (!field.neutral) {
        for (let i = 0; i < skeleton.bones.length; i++) edited[i].copy(skeleton.bones[i].matrixWorld).invert().multiply(offsets[i]);
      }
      skeleton.boneInverses = field.neutral ? original : edited;
      skeleton.update();
    }
    const targets = physiqueSurface && activePhysiqueTargets(physique.targets, appearance);
    for (const surface of surfaces) {
      if (surface === physiqueSurface) editSurface(surface, frame, field, targets, fallback);
      else editSurface(surface, frame, surface.joinedSkin ? field : genericField);
    }
  }
  return { apply, landmarks: frame.landmarks, neutralBounds: frame.neutralBounds, rigLandmarkCount: frame.rigLandmarkCount,
    point(position, role) { return mapWorld(position, roleIndex(role), new Vector3()); },
    get headScale() { return field.headScale; },
    /** Read the pre-fit local surface for a detachable garment, including its authored morphs. */
    restSurface(mesh) {
      if (field.neutral) return null;
      const surface = surfaces.find(record => record.mesh === mesh);
      if (!surface) return null;
      const { position, normal, tangent, morphPosition, morphNormal } = surface;
      return { position, normal, tangent, morphPosition, morphNormal };
    },
    restJointPosition(joint) { return field.neutral ? null : joints.get(joint)?.local.clone(); },
  };
}
