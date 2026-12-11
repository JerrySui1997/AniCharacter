import * as THREE from 'three';

/** Convert both rest vertices and relative shape deltas to avatar bind space. */
function worldGeometry(mesh, owned) {
  const geometry = owned ? mesh.geometry : mesh.geometry.clone();
  const matrix = mesh.matrixWorld;
  const linear = new THREE.Matrix3().setFromMatrix4(matrix);
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(matrix);
  const point = new THREE.Vector3();
  for (const [attribute, targets] of Object.entries(geometry.morphAttributes)) {
    if (attribute !== 'position' && attribute !== 'normal') continue;
    for (const target of targets) {
      for (let i = 0; i < target.count; i++) {
        point.fromBufferAttribute(target, i);
        if (attribute === 'normal') point.applyMatrix3(normalMatrix);
        else if (geometry.morphTargetsRelative) point.applyMatrix3(linear);
        else point.applyMatrix4(matrix);
        target.setXYZ(i, point.x, point.y, point.z);
      }
    }
  }
  return geometry.applyMatrix4(matrix);
}

export function bindMeshes(source, rig, fallback, owned) {
  const output = new THREE.Group();
  source.updateMatrixWorld(true);
  const vertex = new THREE.Vector3();
  source.traverseVisible(mesh => {
    if (!mesh.isMesh) return;
    const geometry = worldGeometry(mesh, owned);
    const positions = geometry.attributes.position;
    const indices = new Uint16Array(positions.count * 4);
    const weights = new Float32Array(positions.count * 4);
    const boneId = rig.indices.get(mesh.userData.bone ?? fallback);
    if (boneId === undefined) throw new Error('A part references a bone outside the character rig.');
    for (let i = 0; i < positions.count; i++) {
      if (!mesh.userData.weights) {
        indices[i * 4] = boneId;
        weights[i * 4] = 1;
        continue;
      }
      const mappings = mesh.userData.weights(vertex.fromBufferAttribute(positions, i));
      for (const [slot, [name, weight]] of mappings.entries()) {
        const index = rig.indices.get(name);
        if (slot > 3 || index === undefined) throw new Error('Invalid skin mapping on ' + mesh.name);
        indices[i * 4 + slot] = weight === 0 ? 0 : index;
        weights[i * 4 + slot] = weight;
      }
    }
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(indices, 4));
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4));
    const bound = new THREE.SkinnedMesh(geometry, mesh.material);
    bound.name = mesh.name || 'Part';
    if (mesh.userData.partSlot) bound.userData.partSlot = mesh.userData.partSlot;
    bound.frustumCulled = false;
    bound.bind(rig.skeleton, new THREE.Matrix4());
    bound.normalizeSkinWeights();
    if (mesh.morphTargetInfluences && bound.morphTargetInfluences) {
      bound.morphTargetInfluences.splice(0, bound.morphTargetInfluences.length, ...mesh.morphTargetInfluences);
      bound.morphTargetDictionary = { ...mesh.morphTargetDictionary };
    }
    output.add(bound);
  });
  return output;
}

export function positioned(source, offset, scale = 1) {
  const group = new THREE.Group();
  group.position.copy(offset);
  group.scale.setScalar(scale);
  group.add(source);
  return group;
}

