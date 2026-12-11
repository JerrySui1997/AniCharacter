import { GlbWriter } from './glb.mjs';
import { portableImage } from './files.mjs';
import { readMmd } from './mmd-reader.mjs';

const FLOAT = 5126, USHORT = 5123, UINT = 5125;
const clamp = value => Math.max(0, Math.min(1, value));

function bounds(array, width) {
  const min = Array(width).fill(Infinity), max = Array(width).fill(-Infinity);
  for (let i = 0; i < array.length; i++) {
    const axis = i % width;
    min[axis] = Math.min(min[axis], array[i]);
    max[axis] = Math.max(max[axis], array[i]);
  }
  return { min, max };
}

function accessor(writer, array, type, width, target, includeBounds = false) {
  const componentType = array instanceof Uint16Array ? USHORT : array instanceof Uint32Array ? UINT : FLOAT;
  return writer.json.accessors.push({
    bufferView: writer.view(array, target), componentType, type, count: array.length / width,
    ...(includeBounds && bounds(array, width)),
  }) - 1;
}

function addRig(writer, model) {
  const { json } = writer, { bones } = model;
  if (!bones.length) return;
  if (bones.length > 65535) throw new Error('The MMD skeleton exceeds the glTF joint index range.');
  const visited = new Uint8Array(bones.length);
  for (let i = 0; i < bones.length; i++) {
    let index = i;
    const chain = [];
    while (index !== -1 && !visited[index]) {
      if (index < 0 || index >= bones.length) throw new Error('An MMD bone refers to a missing parent.');
      visited[index] = 1;
      chain.push(index);
      index = bones[index].parent;
    }
    if (index !== -1 && visited[index] === 1) throw new Error('The MMD bone hierarchy contains a cycle.');
    for (const joint of chain) visited[joint] = 2;
  }
  const inverses = new Float32Array(bones.length * 16);
  for (const [i, { name, english, position, parent, ...properties }] of bones.entries()) {
    const origin = bones[parent]?.position ?? [0, 0, 0];
    json.nodes.push({ name: name || english || `Bone ${i + 1}`, translation: position.map((x, axis) => x - origin[axis]),
      extras: { mmd: { name, english, ...properties } } });
    const offset = i * 16;
    inverses[offset] = inverses[offset + 5] = inverses[offset + 10] = inverses[offset + 15] = 1;
    for (let axis = 0; axis < 3; axis++) inverses[offset + 12 + axis] = -position[axis];
  }
  const roots = [];
  for (const [i, { parent }] of bones.entries()) {
    if (parent < 0) roots.push(i);
    else (json.nodes[parent].children ??= []).push(i);
  }
  const skeleton = roots.length === 1 ? roots[0] : json.nodes.push({ name: 'Armature', children: roots }) - 1;
  json.scenes[0].nodes.push(skeleton);
  json.skins = [{ skeleton, joints: bones.map((_, i) => i), inverseBindMatrices: accessor(writer, inverses, 'MAT4', 16) }];
}

function normalizeWeights(model) {
  for (let i = 0; i < model.joints.length; i += 4) {
    let sum = 0, active = 0;
    for (let j = i; j < i + 4; j++) {
      const value = model.weights[j], joint = model.joints[j];
      if (value < -.0001 || value > 1.0001) throw new Error('An MMD skin weight is outside its valid range.');
      const weight = clamp(value);
      if (!weight) continue;
      if (joint < 0 || joint >= model.bones.length) throw new Error('An MMD vertex is weighted to an unknown joint.');
      let slot = i;
      while (slot < i + active && model.joints[slot] !== joint) slot++;
      if (slot === i + active) {
        model.joints[slot] = joint;
        model.weights[slot] = weight;
        active++;
      } else {
        // A PMX may use the same joint more than once. glTF requires unique active joints.
        model.weights[slot] += weight;
      }
      sum += weight;
    }
    for (let j = i + active; j < i + 4; j++) { model.joints[j] = 0; model.weights[j] = 0; }
    if (!sum) model.weights[i] = 1;
    else for (let j = i; j < i + active; j++) model.weights[j] /= sum;
  }
}

function subset(source, width, ids, Type = source.constructor) {
  const out = new Type(ids.length * width);
  for (let i = 0; i < ids.length; i++) {
    for (let j = 0; j < width; j++) out[i * width + j] = source[ids[i] * width + j];
  }
  return out;
}

function resolvedMorphs(morphs) {
  const cache = new Map(), active = new Set();
  function resolve(index) {
    if (cache.has(index)) return cache.get(index);
    if (active.has(index)) throw new Error('The PMX group morphs contain a cycle.');
    const morph = morphs[index];
    if (!morph) throw new Error('A PMX group morph refers to an unknown morph.');
    active.add(index);
    const result = new Map();
    function accumulate(id, x, y, z) {
      const previous = result.get(id);
      if (previous) { previous[0] += x; previous[1] += y; previous[2] += z; }
      else if (x || y || z) result.set(id, [x, y, z]);
    }
    if (morph.ids) {
      for (let i = 0; i < morph.ids.length; i++) {
        accumulate(morph.ids[i], morph.values[3 * i], morph.values[3 * i + 1], morph.values[3 * i + 2]);
      }
    } else if (morph.members) {
      for (const [member, weight] of morph.members) {
        for (const [id, delta] of resolve(member)) accumulate(id, delta[0] * weight, delta[1] * weight, delta[2] * weight);
      }
    }
    active.delete(index);
    cache.set(index, result);
    return result;
  }
  return morphs.map((morph, i) => ({ name: morph.name || morph.english || `Morph ${i + 1}`, delta: resolve(i) }));
}

function addTarget(writer, count, localIds, deltas) {
  const pairs = [];
  for (const [vertex, delta] of deltas) {
    const local = localIds.get(vertex);
    if (local !== undefined) pairs.push([local, delta]);
  }
  if (!pairs.length) return null;
  pairs.sort((a, b) => a[0] - b[0]);
  const ids = count > 65535 ? new Uint32Array(pairs.length) : new Uint16Array(pairs.length);
  const values = new Float32Array(pairs.length * 3);
  pairs.forEach(([id, value], i) => { ids[i] = id; values.set(value, i * 3); });
  const extent = bounds(values, 3);
  if (pairs.length < count) {
    extent.min = extent.min.map(x => Math.min(0, x));
    extent.max = extent.max.map(x => Math.max(0, x));
  }
  return writer.json.accessors.push({
    componentType: FLOAT, type: 'VEC3', count, ...extent,
    sparse: { count: pairs.length, indices: { bufferView: writer.view(ids), componentType: ids instanceof Uint16Array ? USHORT : UINT },
      values: { bufferView: writer.view(values) } },
  }) - 1;
}

function addSurface(writer, model, source, first, material, morphs) {
  const ids = [], localIds = new Map();
  const indices = [];
  for (let i = first; i < first + source.size; i++) {
    const vertex = model.indices[i];
    if (!localIds.has(vertex)) { localIds.set(vertex, ids.length); ids.push(vertex); }
    indices.push(localIds.get(vertex));
  }
  const attrs = {}, json = writer.json;
  const attribute = (source, width, Type, includeBounds) => accessor(writer, subset(source, width, ids, Type), 'VEC' + width, width, 34962, includeBounds);
  attrs.POSITION = attribute(model.positions, 3, Float32Array, true);
  attrs.NORMAL = attribute(model.normals, 3, Float32Array);
  attrs.TEXCOORD_0 = attribute(model.uv, 2, Float32Array);
  if (model.bones.length) {
    attrs.JOINTS_0 = attribute(model.joints, 4, Uint16Array);
    attrs.WEIGHTS_0 = attribute(model.weights, 4, Float32Array);
  }
  const Index = ids.length > 65535 ? Uint32Array : Uint16Array;
  const primitive = { attributes: attrs, material, indices: accessor(writer, Index.from(indices), 'SCALAR', 1, 34963) };
  const mesh = { name: source.name, primitives: [primitive] };
  const names = [];
  for (const { name, delta } of morphs) {
    const position = addTarget(writer, ids.length, localIds, delta);
    if (position !== null) {
      (primitive.targets ??= []).push({ POSITION: position });
      names.push(name);
    }
  }
  if (names.length) mesh.extras = { targetNames: names };
  const node = { name: source.name, mesh: json.meshes.push(mesh) - 1 };
  if (model.bones.length) node.skin = 0;
  json.scenes[0].nodes.push(json.nodes.push(node) - 1);
}

/** Convert an arbitrary MMD model to an independently editable, self-contained GLB. */
export async function convertMmd(bytes, format, files) {
  const model = readMmd(bytes, format);
  const { meta } = model;
  const source = { name: meta.name, terms: [meta.comment, meta.englishComment].filter(Boolean).join('\n') };
  const json = {
    asset: { version: '2.0', generator: 'AniCharacter MMD importer', extras: { source, mmd: meta } },
    scene: 0, scenes: [{ name: meta.name, nodes: [] }], nodes: [], meshes: [], materials: [], accessors: [],
  };
  const writer = new GlbWriter(json), textureCache = new Map();
  for (const warning of model.warnings) files.warnings.add(warning);
  if (meta.rigidBodies || meta.softBodies) files.warnings.add('MMD physics is stored as ordinary rigged geometry in this editor.');
  if (model.materials.some(m => m.extras.sphere || m.extras.sharedToon || typeof m.extras.toon === 'string' || m.extras.toonReference)) {
    files.warnings.add('MMD sphere and toon shading use the diffuse material fallback.');
  }
  if (model.bones.length) { normalizeWeights(model); addRig(writer, model); }
  async function texture(reference) {
    const file = files.find(reference);
    if (!file) { files.missing(reference); return null; }
    if (textureCache.has(file)) return textureCache.get(file);
    let resource;
    try { resource = await portableImage(file); }
    catch (cause) { throw new Error(`Could not read MMD texture "${reference}".`, { cause }); }
    const image = (json.images ??= []).push({ name: file.name, bufferView: writer.view(resource.bytes), mimeType: resource.mimeType }) - 1;
    const index = (json.textures ??= []).push({ source: image }) - 1;
    const result = { index, alpha: resource.alpha };
    textureCache.set(file, result);
    return result;
  }
  const morphs = resolvedMorphs(model.morphs);
  let first = 0;
  for (const source of model.materials) {
    if (!source.size) continue;
    const map = source.texture ? await texture(source.texture) : null;
    const pbr = { baseColorFactor: source.color.map(clamp), metallicFactor: 0,
      roughnessFactor: Math.min(1, Math.pow(2 / (Math.max(0, source.extras.shininess) + 2), .25)) };
    if (map) pbr.baseColorTexture = { index: map.index };
    const details = { ...source.extras };
    const toon = details.toonReference || (typeof details.toon === 'string' ? details.toon :
      details.sharedToon ? 'toon' + String(details.toon + 1).padStart(2, '0') + '.bmp' : null);
    for (const [key, reference] of [['sphereTexture', details.sphere], ['toonTexture', toon]]) {
      if (!reference) continue;
      // Standard MMD installations supply the ten numbered toon ramps themselves.
      if (key === 'toonTexture' && /^(?:.*[\\/])?toon\d\d\.bmp$/i.test(reference) && !files.find(reference)) continue;
      const companion = await texture(reference);
      if (companion) details[key] = companion.index;
    }
    const material = { name: source.name, pbrMetallicRoughness: pbr, doubleSided: source.doubleSided, extras: { mmd: details } };
    if (pbr.baseColorFactor[3] < 1) material.alphaMode = 'BLEND';
    else if (map?.alpha) { material.alphaMode = 'MASK'; material.alphaCutoff = .02; }
    addSurface(writer, model, source, first, json.materials.push(material) - 1, morphs);
    first += source.size;
  }
  return writer.finish();
}
