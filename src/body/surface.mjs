import { BufferGeometry, DynamicDrawUsage, Float32BufferAttribute, Matrix3, Matrix4, Quaternion, Vector3 } from 'three';
import { JOINED_SKIN, roleIndex, WEIGHT_COUNT } from './field.mjs';

function sameMatrix(a, b) {
  return a.elements.every((v, i) => Math.abs(v - b.elements[i]) <= 1e-7 * Math.max(1, Math.abs(v), Math.abs(b.elements[i])));
}

function skinPrefix(mesh, result) {
  return mesh.isSkinnedMesh ? result.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse) : result.copy(mesh.matrixWorld);
}

function namedRegion(name = '') {
  if (/hair|ponytail|fringe|eyelash|eyeline|eyebrow|eyeball|sclera|iris|teeth|tongue|髪|頭髮|头发|睫毛|眉毛/i.test(name) ||
    /(?:^|[^a-z])(face|eye|eyes|head|brows|brow|mouth|bangs|scalp|wig|hat)(?:$|[^a-z])/i.test(name)) return roleIndex('head');
  return -1;
}

function meshRole(mesh, getBoneRole) {
  let inferred = -1;
  for (let node = mesh; node; node = node.parent) {
    if (['head', 'hair', 'accessory'].includes(node.userData.partSlot)) return roleIndex('head');
    if (!mesh.isSkinnedMesh && node.isBone) return getBoneRole(node);
    if (inferred < 0) inferred = namedRegion(node.name);
  }
  if (inferred < 0 && !Array.isArray(mesh.material)) inferred = namedRegion(mesh.material?.name);
  return inferred;
}

function materialHints(mesh) {
  if (!Array.isArray(mesh.material)) return null;
  const roles = mesh.material.map(m => namedRegion(m?.name));
  if (!roles.some(role => role >= 0)) return null;
  const { geometry } = mesh, indices = geometry.index;
  const result = new Int8Array(geometry.attributes.position.count).fill(-1);
  for (const { start, count, materialIndex } of geometry.groups) {
    const role = roles[materialIndex];
    if (role === undefined || role < 0) continue;
    for (let i = start; i < Math.min(start + count, indices?.count ?? result.length); i++) result[indices ? indices.getX(i) : i] = role;
  }
  return result;
}

/** Preserve each vertex's actual rest skin, including models whose displayed stance differs from bind pose. */
export function captureSurface(mesh, skin, getBoneRole) {
  const geometry = mesh.geometry, position = geometry.attributes.position;
  if (!position?.count) return null;
  const { skinIndex, skinWeight } = geometry.attributes;
  const world = new Float64Array(position.count * 3), vertex = new Vector3();
  const prefix = skinPrefix(mesh, new Matrix4()), inner = new Matrix4(), inverse = new Matrix4(), fromMesh = new Matrix4();
  const common = !skin || skin.offsets.every(m => sameMatrix(m, skin.offsets[0]));
  const localMatrices = common ? null : new Float64Array(position.count * 16);
  const inverseMatrices = common ? null : new Float64Array(position.count * 16);
  if (skin && common && skin.offsets.length) inner.multiplyMatrices(skin.offsets[0], mesh.bindMatrix);
  if (common) fromMesh.multiplyMatrices(prefix, inner);
  for (let i = 0; i < position.count; i++) {
    if (!common) {
      inner.elements.fill(0);
      let weightSum = 0;
      for (let j = 0; j < skinWeight.itemSize; j++) {
        const w = skinWeight.getComponent(i, j), part = skin.offsets[skinIndex.getComponent(i, j)];
        if (!w || !part) continue;
        for (let k = 0; k < 16; k++) inner.elements[k] += w * part.elements[k];
        weightSum += w;
      }
      if (weightSum > 0) inner.multiplyScalar(1 / weightSum);
      else inner.identity();
      inner.multiply(mesh.bindMatrix);
      inner.toArray(localMatrices, i * 16);
      inverse.copy(inner).invert().toArray(inverseMatrices, i * 16);
      fromMesh.multiplyMatrices(prefix, inner);
    }
    vertex.fromBufferAttribute(position, i).applyMatrix4(fromMesh).toArray(world, i * 3);
  }
  let visible = true;
  for (let node = mesh; node; node = node.parent) if (!node.visible) { visible = false; break; }
  return { mesh, geometry, position, world, visible, skin, prefix, inner, inverseMatrices, localMatrices,
    hint: meshRole(mesh, getBoneRole), materialHints: materialHints(mesh),
    normal: geometry.attributes.normal, tangent: geometry.attributes.tangent,
    morphPosition: geometry.morphAttributes.position, morphNormal: geometry.morphAttributes.normal };
}

function outputFor(input) {
  const result = new Float32BufferAttribute(new Float32Array(input.count * input.itemSize), input.itemSize);
  result.name = input.name;
  return result.setUsage(DynamicDrawUsage);
}

function differences(target, position, relative) {
  const indices = [];
  for (let i = 0; i < target.count; i++) {
    if (target.getX(i) !== (relative ? 0 : position.getX(i)) || target.getY(i) !== (relative ? 0 : position.getY(i)) ||
      target.getZ(i) !== (relative ? 0 : position.getZ(i))) indices.push(i);
  }
  return Uint32Array.from(indices);
}

function prepare(s, frame, field) {
  const { mesh, geometry, position } = s, p = new Vector3(), { skinIndex, skinWeight } = geometry.attributes;
  s.weights = new Float32Array(position.count * WEIGHT_COUNT);
  s.unit = s.world;
  s.headOnly = true;
  for (let i = 0; i < position.count; i++) {
    p.fromArray(s.world, i*3).applyMatrix4(frame.toUnit).toArray(s.unit, i*3);
    const offset = i*WEIGHT_COUNT, hint = s.hint >= 0 ? s.hint : s.materialHints?.[i] ?? -1;
    if (hint >= 0 || !s.skin) field.addWeights(p, hint, s.weights, offset);
    else {
      let assigned = 0, total = 0;
      for (let j = 0; j < skinWeight.itemSize; j++) {
        const value = skinWeight.getComponent(i, j), role = s.skin.roles[skinIndex.getComponent(i, j)];
        if (!value) continue;
        total += value;
        if (role === undefined || role < 0) continue;
        s.weights[offset + role] += value;
        assigned += value;
      }
      if (total > 0 && Math.abs(total - 1) > 1e-6) {
        for (let k = 0; k < WEIGHT_COUNT; k++) s.weights[offset+k] /= total;
        assigned /= total;
      }
      if (assigned < 1) field.addWeights(p, -1, s.weights, offset, 1 - assigned);
    }
    if (s.joinedSkin) field.blendJoinedSkin(p, s.weights, offset);
    s.headOnly &&= s.weights[offset + roleIndexHead] > .999999;
  }
  s.unitFromMesh = frame.toUnit.clone().multiply(s.prefix);
  if (!s.localMatrices) s.unitFromMesh.multiply(s.inner);
  s.inverseInner = s.inner.clone().invert();
  s.editedPosition = outputFor(position);
  s.editedNormal = s.normal && outputFor(s.normal);
  s.editedTangent = s.tangent && outputFor(s.tangent);
  s.editedMorphPosition = s.morphPosition?.map(outputFor);
  s.editedMorphNormal = s.morphNormal?.map(outputFor);
  s.changedIndices = s.morphPosition?.map(m => differences(m, position, geometry.morphTargetsRelative));
  if(!s.headOnly && geometry.morphTargetsRelative && s.morphPosition?.length) {
    const names=s.mesh.userData.sourceTargetNames??[];
    s.sharedFaceMorphs=new Map();
    for(const [index,name] of names.entries()) {
      const shared=name?.replace(/^FaceSide(Fit)?\//, 'Feature$1/');
      if(!shared||shared===name)continue;
      const sharedIndex=names.indexOf(shared);
      if(sharedIndex>=0&&sharedIndex<index)s.sharedFaceMorphs.set(index,sharedIndex);
    }
  }
  // Subtract the unrounded shaped base so two opposite expression deltas still cancel.
  if (!s.headOnly && geometry.morphTargetsRelative && s.morphPosition?.length) {
    s.morphBase = new Float64Array(position.count * 3);
  }
  s.smoothGeometry = new BufferGeometry();
  s.smoothGeometry.setIndex(geometry.index).setAttribute('position', position);
  if (s.normal && !s.headOnly) {
    s.smoothGeometry.computeVertexNormals();
    s.oldSmooth = s.smoothGeometry.attributes.normal.clone();
  }
  s.smoothGeometry.setAttribute('position', s.editedPosition);
  s.lastMorphScale = 1;
  s.applied = false;
}
const roleIndexHead = roleIndex('head');

// Rotate authored split/toon normals by the triangle normal change, preserving the sculpted shading offset.
function updateNormals(s, field) {
  if (!s.normal || !s.oldSmooth) return;
  s.smoothGeometry.computeVertexNormals();
  const smooth = s.smoothGeometry.attributes.normal;
  const a = new Vector3(), b = new Vector3(), p = new Vector3(), rotation = new Quaternion();
  const sample = new Vector3(), joinedRotation = new Quaternion();
  const toUnit = new Matrix3(), toLocal = new Matrix3(), transform = new Matrix4();
  if (s.joinedSkin && !s.localMatrices) {
    toUnit.getNormalMatrix(s.unitFromMesh);
    toLocal.copy(toUnit).invert();
  }
  for (let i = 0; i < s.normal.count; i++) {
    a.fromBufferAttribute(s.oldSmooth, i); b.fromBufferAttribute(smooth, i);
    if (a.lengthSq() > .5 && b.lengthSq() > .5) rotation.setFromUnitVectors(a, b);
    else rotation.identity();
    p.fromBufferAttribute(s.normal, i);
    const joined = s.weights[i * WEIGHT_COUNT + JOINED_SKIN];
    if (joined > 0 && p.lengthSq() > .5) {
      if (s.localMatrices) {
        toUnit.getNormalMatrix(transform.fromArray(s.localMatrices, i * 16).premultiply(s.unitFromMesh));
        toLocal.copy(toUnit).invert();
      }
      a.copy(p).normalize();
      b.copy(p).applyNormalMatrix(toUnit);
      field.shapeJoinedNormal(sample.fromArray(s.unit, i * 3), b).applyNormalMatrix(toLocal);
      if (b.lengthSq() > .5) rotation.slerp(joinedRotation.setFromUnitVectors(a, b), Math.min(1, joined));
    }
    p.applyQuaternion(rotation);
    s.editedNormal.setXYZ(i, p.x, p.y, p.z);
    if (s.tangent) {
      p.fromBufferAttribute(s.tangent, i).applyQuaternion(rotation);
      s.editedTangent.setXYZW(i, p.x, p.y, p.z, s.tangent.getW(i));
    }
    for (let j = 0; j < (s.morphNormal?.length ?? 0); j++) {
      p.fromBufferAttribute(s.morphNormal[j], i).applyQuaternion(rotation);
      s.editedMorphNormal[j].setXYZ(i, p.x, p.y, p.z);
    }
  }
  s.geometry.setAttribute('normal', s.editedNormal); s.editedNormal.needsUpdate = true;
  if (s.tangent) { s.geometry.setAttribute('tangent', s.editedTangent); s.editedTangent.needsUpdate = true; }
  if (s.morphNormal) s.geometry.morphAttributes.normal = s.editedMorphNormal;
}

function clearBounds(s) {
  s.geometry.boundingBox = s.geometry.boundingSphere = null;
  if (s.mesh.isSkinnedMesh) s.mesh.boundingBox = s.mesh.boundingSphere = null;
}

function offsetPhysique(point, vertex, targets) {
  const offset = vertex * 3;
  for (const { deltas, weight } of targets) {
    point.x += deltas[offset] * weight;
    point.y += deltas[offset + 1] * weight;
    point.z += deltas[offset + 2] * weight;
  }
}

/** Bake the absolute result into instance-owned buffers and update the corresponding morph positions. */
export function editSurface(s, frame, field, physiqueTargets = [], fallback) {
  if (field.neutral) {
    if (!s.applied) return;
    if (s.morphPosition || s.morphNormal) s.geometry.dispose();
    s.geometry.setAttribute('position', s.position);
    if (s.normal) s.geometry.setAttribute('normal', s.normal);
    if (s.tangent) s.geometry.setAttribute('tangent', s.tangent);
    if (s.morphPosition) s.geometry.morphAttributes.position = s.morphPosition;
    if (s.morphNormal) s.geometry.morphAttributes.normal = s.morphNormal;
    s.applied = false; s.lastMorphScale = 1;
    clearBounds(s);
    return;
  }
  if (!s.weights) prepare(s, frame, field);
  const { geometry, position, editedPosition } = s, relative = geometry.morphTargetsRelative;
  const p = new Vector3(), shaped = new Vector3(), base = new Vector3(), matrix = new Matrix4();
  const generic = fallback && new Vector3();
  const meshFromUnit = skinPrefix(s.mesh, new Matrix4()).invert().multiply(frame.toWorld);
  if (!s.inverseMatrices) meshFromUnit.premultiply(s.inverseInner);
  const fromUnit = (out, i) => {
    out.applyMatrix4(meshFromUnit);
    if (s.inverseMatrices) out.applyMatrix4(matrix.fromArray(s.inverseMatrices, i*16));
    return out;
  };
  let headOffset;
  if (s.headOnly) headOffset = field.map(p.set(0,0,0), s.weights, 0, new Vector3());
  const mapPoint = i => {
    const offset = i * WEIGHT_COUNT;
    field.map(p, s.weights, offset, shaped);
    const fraction = fallback?.weights[i];
    if (fraction) shaped.lerp(fallback.field.map(p, s.weights, offset, generic), fraction / 255);
  };
  // WebGL's morph texture is keyed by geometry and target count. Disposal invalidates it for edited data.
  const writeMorph = !s.headOnly || !relative || field.headScale !== s.lastMorphScale;
  if (writeMorph && (s.morphPosition || s.morphNormal)) geometry.dispose();
  for (let i = 0; i < position.count; i++) {
    p.fromArray(s.unit, i*3);
    if (headOffset) shaped.copy(p).multiplyScalar(field.headScale).add(headOffset);
    else mapPoint(i);
    fromUnit(shaped, i);
    if (physiqueTargets.length) offsetPhysique(shaped, i, physiqueTargets);
    if (s.morphBase) shaped.toArray(s.morphBase, i*3);
    editedPosition.setXYZ(i, shaped.x, shaped.y, shaped.z);
  }
  geometry.setAttribute('position', editedPosition); editedPosition.needsUpdate = true;
  updateNormals(s, field);
  if (writeMorph && s.morphPosition) {
    for (let j = 0; j < s.morphPosition.length; j++) {
      const source = s.morphPosition[j], target = s.editedMorphPosition[j];
      const sharedIndex=s.sharedFaceMorphs?.get(j);
      const shared=s.morphPosition[sharedIndex], sharedEdited=s.editedMorphPosition[sharedIndex];
      if (!relative) target.array.set(editedPosition.array);
      for (const i of s.changedIndices[j]) {
        p.fromBufferAttribute(source, i);
        if(shared&&p.x===-shared.getX(i)&&p.y===-shared.getY(i)&&p.z===-shared.getZ(i)) {
          // Keep the inactive half of a facial edit stationary through a non-linear body fit.
          shaped.fromBufferAttribute(sharedEdited,i).negate();
        } else if (headOffset) {
          if (!relative) p.sub(base.fromBufferAttribute(position, i));
          shaped.copy(p).multiplyScalar(field.headScale);
          if (!relative) shaped.add(base.fromBufferAttribute(editedPosition, i));
        } else {
          if (relative) p.add(base.fromBufferAttribute(position, i));
          if (s.localMatrices) p.applyMatrix4(matrix.fromArray(s.localMatrices, i*16));
          p.applyMatrix4(s.unitFromMesh);
          mapPoint(i);
          fromUnit(shaped, i);
          if (physiqueTargets.length) offsetPhysique(shaped, i, physiqueTargets);
          if (relative) shaped.sub(base.fromArray(s.morphBase, i*3));
        }
        target.setXYZ(i, shaped.x, shaped.y, shaped.z);
      }
      target.needsUpdate = true;
    }
    geometry.morphAttributes.position = s.editedMorphPosition;
  }
  s.lastMorphScale = field.headScale;
  s.applied = true;
  clearBounds(s);
}
