import { writeHairMaterial, writeHairDefault } from '../standard-hair.mjs';
import { Matrix4 } from 'three';
import { GlbWriter, readGlb } from '../import/glb.mjs';
import { dataBytes } from '../import/files.mjs';
import { bakeFacePaint } from '../face/paint-export.mjs';

function floats(attribute) {
  const { count, itemSize } = attribute;
  const values = new Float32Array(count * itemSize);
  for (let i = 0; i < count; i++) for (let j = 0; j < itemSize; j++) values[i * itemSize + j] = attribute.getComponent(i, j);
  return values;
}

function matchesSource(attribute, original) {
  if (!original || attribute.count !== original.count || attribute.itemSize !== original.itemSize) return false;
  for (let i = 0; i < attribute.count; i++) for (let j = 0; j < attribute.itemSize; j++) {
    const a = attribute.getComponent(i,j), b = original.getComponent(i,j);
    if (a !== b) return false;
  }
  return true;
}

function copyVrmMeshReferences(vrm, source, duplicate) {
  if (!vrm) return;
  const references = [vrm.firstPerson?.meshAnnotations, ...(vrm.blendShapeMaster?.blendShapeGroups ?? []).map(group => group.binds)];
  for (const list of references) {
    if (list) list.push(...list.filter(entry => entry.mesh === source).map(entry => ({ ...entry, mesh: duplicate })));
  }
}

/** Replace edited accessors in the source GLB, retaining node IDs, shaders, VRM metadata and animation clips. */
export function exportImportedCharacter(source, avatar, template) {
  const { json, binary } = readGlb(template.canonicalBytes ?? template.facePaintBase ?? source);
  const writer = new GlbWriter(json);
  const [primary, ...otherBuffers] = json.buffers;
  const original = primary.uri ? dataBytes(primary.uri) : binary;
  if (original) writer.append(original.subarray(0, primary.byteLength));
  function accessor(values, type, bounds = false, target, sparseMorph = false) {
    const size = type === 'MAT4' ? 16 : Number(type.at(-1));
    const definition = { componentType: 5126, type, count: values.length / size };
    if (sparseMorph) {
      const indices = [];
      for (let i = 0; i < definition.count; i++) {
        if (values[i*3] || values[i*3+1] || values[i*3+2]) indices.push(i);
      }
      if (indices.length && indices.length < definition.count * .65) {
        const Index = indices.at(-1) > 65535 ? Uint32Array : Uint16Array;
        const changes = new Float32Array(indices.length * 3);
        for (let i = 0; i < indices.length; i++) {
          const j = indices[i]*3;
          changes[i*3] = values[j]; changes[i*3+1] = values[j+1]; changes[i*3+2] = values[j+2];
        }
        definition.sparse = { count: indices.length,
          indices: { bufferView: writer.view(Index.from(indices)), componentType: Index === Uint32Array ? 5125 : 5123 },
          values: { bufferView: writer.view(changes) } };
      }
    }
    if (!definition.sparse) definition.bufferView = writer.view(values, target);
    if (bounds) {
      const min = Array(size).fill(Infinity), max = Array(size).fill(-Infinity);
      for (let i = 0; i < values.length; i++) {
        const n = i % size;
        min[n] = Math.min(min[n], values[i]); max[n] = Math.max(max[n], values[i]);
      }
      definition.min = min; definition.max = max;
    }
    return (json.accessors ??= []).push(definition)-1;
  }

  const emptyDeltas = new Map();
  function faceAccessor(attribute, bounds) {
    const values = floats(attribute);
    if (values.some(v => v !== 0)) return accessor(values, 'VEC3', bounds, 34962, true);
    // A single zero accessor serves the unaffected layers of this vertex count.
    if (!emptyDeltas.has(attribute.count)) emptyDeltas.set(attribute.count, accessor(values, 'VEC3', true, 34962));
    return emptyDeltas.get(attribute.count);
  }

  // glTF allows different nodes (e.g. a pair of boots) to instance one mesh.
  // A spatial edit can give those instances different vertices.
  const originals = json.meshes.map(mesh => structuredClone(mesh));
  const firstUse = new Set(), instances = new Map(), updatedSkins = new Set(), primitives = new Map();
  const activeMeshNodes = new Set([...avatar.sourceMeshes.keys()].map(mesh => mesh.userData.sourceNode));
  for (const [index, node] of json.nodes.entries()) {
    if (node.mesh !== undefined && !activeMeshNodes.has(index)) firstUse.add(node.mesh);
  }
  avatar.model.traverse(mesh => {
    if (!mesh.isMesh) return;
    const { sourceNode: nodeId, sourceMesh: meshId, sourcePrimitive = 0 } = mesh.userData;
    if (!Number.isInteger(nodeId) || !originals[meshId]?.primitives[sourcePrimitive]) {
      throw new Error('A character surface could not be matched to its source mesh.');
    }
    const node = json.nodes[nodeId];
    if (avatar.standard && mesh.morphTargetInfluences) node.weights = [...mesh.morphTargetInfluences];
    if (!instances.has(nodeId)) {
      const index = firstUse.has(meshId) ? json.meshes.push(structuredClone(originals[meshId]))-1 : meshId;
      if (index !== meshId) copyVrmMeshReferences(json.extensions?.VRM, meshId, index);
      firstUse.add(meshId);
      instances.set(nodeId, index);
      node.mesh = index;
    }
    const outputMesh = json.meshes[instances.get(nodeId)];
    const primitive = outputMesh.primitives[sourcePrimitive];
    if (avatar.facePaint?.touched.has(mesh)) primitives.set(mesh,primitive);
    writeHairMaterial(primitive, avatar.standardHair);
    const geometry = mesh.geometry;
    const neutral = avatar.sourceMeshes.get(mesh).geometry;
    for (const [key, semantic] of [['position','POSITION'],['normal','NORMAL'],['tangent','TANGENT']]) {
      const attribute = geometry.attributes[key];
      if (attribute && primitive.attributes[semantic] !== undefined && !matchesSource(attribute,neutral.attributes[key])) {
        primitive.attributes[semantic] = accessor(floats(attribute), 'VEC'+attribute.itemSize, key === 'position', 34962);
      }
      for (const [i, target] of (primitive.targets ?? []).entries()) {
        const morph = geometry.morphAttributes[key]?.[i];
        if (morph && target[semantic] !== undefined && !matchesSource(morph,neutral.morphAttributes[key]?.[i])) {
          target[semantic] = accessor(floats(morph), 'VEC3', key === 'position', 34962, true);
        }
      }
    }
    if (nodeId === template.standardFace?.node) {
      const names = mesh.userData.sourceTargetNames;
      for (let i = primitive.targets.length; i < names.length; i++) {
        primitive.targets.push({
          POSITION: faceAccessor(geometry.morphAttributes.position[i], true),
          NORMAL: faceAccessor(geometry.morphAttributes.normal[i], false),
        });
      }
      outputMesh.extras.targetNames = names.slice();
      if (outputMesh.weights) while (outputMesh.weights.length < names.length) outputMesh.weights.push(0);
    }
    if (mesh.isSkinnedMesh && !updatedSkins.has(node.skin)) {
      const binds = mesh.skeleton.boneInverses, matrices = new Float32Array(binds.length * 16);
      const matrix = new Matrix4();
      for (const [i, inverse] of binds.entries()) matrix.multiplyMatrices(inverse, mesh.bindMatrix).toArray(matrices, i * 16);
      json.skins[node.skin].inverseBindMatrices = accessor(matrices, 'MAT4');
      updatedSkins.add(node.skin);
    }
  });
  const deltas = new Map();
  for (const [index, { object, translation }] of avatar.sourceNodes) {
    const delta = object.position.clone().sub(translation);
    if (delta.lengthSq() < 1e-24) continue;
    deltas.set(index, delta.toArray());
    const node = json.nodes[index];
    if (node.matrix) object.position.toArray(node.matrix, 12);
    else node.translation = object.position.toArray();
  }
  for (const clip of json.animations ?? []) {
    for (const channel of clip.channels) {
      const delta = deltas.get(channel.target.node);
      if (!delta || channel.target.path !== 'translation') continue;
      const sampler = clip.samplers[channel.sampler], keys = template.animationTranslations?.get(sampler.output);
      if (!keys) throw new Error('Could not read the imported translation animation for this joint.');
      const values = floats(keys);
      const cubic = sampler.interpolation === 'CUBICSPLINE';
      for (let k = cubic ? 3 : 0; k < values.length; k += cubic ? 9 : 3) {
        for (let axis = 0; axis < 3; axis++) values[k + axis] += delta[axis];
      }
      channel.sampler = clip.samplers.push({ ...sampler, output: accessor(values, 'VEC3') })-1;
    }
  }
  writeHairDefault(json, avatar.standardHair);
  bakeFacePaint(json,writer,avatar.facePaint,primitives,
    attribute=>accessor(floats(attribute),'VEC'+attribute.itemSize,false,34962));
  return writer.finish(otherBuffers);
}
