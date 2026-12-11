import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { deflateSync, inflateSync } from 'node:zlib';

const input = process.argv.slice(2).find(value => !value.startsWith('--')) ?? '.cache/open/eden/Eden-Broadside-4115.vrm';
const original = readFileSync(input);
const sha256 = createHash('sha256').update(original).digest('hex');
if (sha256 !== '2fccad12e6bd4ea1cdb6fb3f168923e2a6fb335d4743c812d14d70c9457351c3') {
  throw new Error('Expected the verified Broadside Eden VRM archive member.');
}
const jsonLength = original.readUInt32LE(12);
const source = JSON.parse(original.subarray(20, 20 + jsonLength));
const sourceBinary = original.subarray(28 + jsonLength);
const vrm = source.extensions.VRM;

const sourceInfo = {
  author: 'Vector Meldrew / Broadside, with 3D production by Polygonal Mind',
  model: 'Eden #4115',
  license: 'CC0-1.0',
  licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
  url: 'https://broadside2037.com/vrchat-avatars/anime-blue-hair-eden-4115',
  terms: 'https://broadside2037.com/licence',
  archiveUrl: 'https://broadside2037.com/api/vrm/4115?download=1',
  archiveSha256: '14eb2d4c80ec7083b5950bc72e727eb1a0fa3bb1e552ff4ed4d4aa1ad533513a',
  sha256,
};

const gltf = {
  asset: { version: '2.0', generator: 'AniCharacter CC0 starter preparation' },
  scene: 0,
  scenes: structuredClone(source.scenes),
  nodes: structuredClone(source.nodes),
  extensionsUsed: ['KHR_materials_unlit', 'KHR_texture_transform'],
  meshes: [], materials: [], skins: [], textures: [], images: [],
  samplers: source.samplers,
  accessors: [], bufferViews: [], buffers: [],
  extras: { source: sourceInfo },
};
const chunks = [];
let byteLength = 0;

function sourceView(index) {
  const { byteOffset = 0, byteLength } = source.bufferViews[index];
  return sourceBinary.subarray(byteOffset, byteOffset + byteLength);
}
function addView(bytes, target) {
  gltf.bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: bytes.length, ...(target && { target }) });
  const padding = (4 - bytes.length % 4) % 4;
  chunks.push(bytes, Buffer.alloc(padding));
  byteLength += bytes.length + padding;
  return gltf.bufferViews.length - 1;
}
const dimensions = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const types = { 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
function readAccessor(index) {
  const a = source.accessors[index];
  const Type = types[a.componentType];
  const bytes = sourceView(a.bufferView);
  return new Type(bytes.buffer, bytes.byteOffset + (a.byteOffset ?? 0), a.count * dimensions[a.type]);
}
function appendAccessor(values, type, componentType, target, bounds = false) {
  const size = dimensions[type];
  const count = values.length / size;
  const bytes = Buffer.from(values.buffer, values.byteOffset, values.byteLength);
  const a = { bufferView: addView(bytes, target), componentType, count, type };
  if (bounds) {
    a.min = Array(size).fill(Infinity);
    a.max = Array(size).fill(-Infinity);
    values.forEach((value, index) => {
      const axis = index % size;
      a.min[axis] = Math.min(a.min[axis], value);
      a.max[axis] = Math.max(a.max[axis], value);
    });
  }
  gltf.accessors.push(a);
  return gltf.accessors.length - 1;
}
function pngChunk(type, data) {
  const payload = Buffer.concat([Buffer.from(type), data]);
  let crc = 0xffffffff;
  for (const byte of payload) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  const size = Buffer.alloc(4);
  const checksum = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([size, payload, checksum]);
}
function neutralEyes(png) {
  const header = png.subarray(16, 29);
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  if (header[8] !== 8 || header[9] !== 6 || header[12] !== 0) throw new Error('Expected noninterlaced RGBA atlas');
  const chunks = [];
  for (let offset = 8; offset + 12 <= png.length;) {
    const size = png.readUInt32BE(offset);
    if (png.toString('ascii', offset + 4, offset + 8) === 'IDAT') {
      chunks.push(png.subarray(offset + 8, offset + 8 + size));
    }
    offset += size + 12;
  }
  const scanlines = inflateSync(Buffer.concat(chunks));
  const stride = width * 4;
  const pixels = Buffer.alloc(stride * height);
  function paeth(a, b, c) {
    const p = a + b - c;
    const da = Math.abs(p - a), db = Math.abs(p - b), dc = Math.abs(p - c);
    if (da <= db && da <= dc) return a;
    return db <= dc ? b : c;
  }
  for (let y = 0; y < height; y++) {
    const filter = scanlines[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const index = y * stride + i;
      const a = i >= 4 ? pixels[index - 4] : 0;
      const b = y > 0 ? pixels[index - stride] : 0;
      const c = y > 0 && i >= 4 ? pixels[index - stride - 4] : 0;
      const predict = [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter];
      pixels[index] = scanlines[y * (stride + 1) + i + 1] + predict;
    }
  }
  // Replace the two painted X motifs while retaining the authored eye island
  // coverage, alpha, UVs and geometry.
  for (const [cx, cy] of [[856, 90], [967, 114]]) {
    for (let y = cy - 34; y <= cy + 34; y++) {
      for (let x = cx - 34; x <= cx + 34; x++) {
        const radius = Math.hypot(x - cx, y - cy);
        if (radius > 33) continue;
        const index = (y * width + x) * 4;
        const highlight = Math.hypot(x - cx + 8, y - cy + 9);
        const streak = Math.sin(Math.atan2(y - cy, x - cx) * 29 + radius / 8) * 7;
        const light = 0.78 + (y - cy + 33) / 160;
        let color = [211, 217, 221];
        if (radius < 29) color = [(73 + streak) * light, (139 + streak) * light, (148 + streak) * light];
        if (radius < 13 || (radius >= 27 && radius < 30)) color = [20, 31, 43];
        if (highlight < 4.5) color = [238, 246, 245];
        for (let channel = 0; channel < 3; channel++) pixels[index + channel] = color[channel];
      }
    }
  }
  const encoded = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    pixels.copy(encoded, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([png.subarray(0, 8), pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(encoded)), pngChunk('IEND', Buffer.alloc(0))]);
}
const textureMap = new Map();
function mapTexture(index, neutral = false) {
  const key = neutral ? index + ':neutral' : index;
  if (!textureMap.has(key)) {
    const texture = source.textures[index];
    const image = source.images[texture.source];
    const data = sourceView(image.bufferView);
    const bufferView = addView(neutral ? neutralEyes(data) : data);
    gltf.images.push({ mimeType: image.mimeType, bufferView });
    gltf.textures.push({ ...texture, source: gltf.images.length - 1 });
    textureMap.set(key, gltf.textures.length - 1);
  }
  return textureMap.get(key);
}
const cleanClothing = {
  Top: [0.0865, 0.144, 0.227, 1],
  Pants: [0.0296, 0.041, 0.063, 1],
  Shoes: [0.0356, 0.051, 0.076, 1],
};
function addMaterial(index, name) {
  const material = structuredClone(source.materials[index]);
  material.name = name;
  delete material.emissiveTexture;
  delete material.emissiveFactor;
  const pbr = material.pbrMetallicRoughness;
  if (cleanClothing[name]) {
    delete pbr.baseColorTexture;
    pbr.baseColorFactor = cleanClothing[name];
    material.alphaMode = 'OPAQUE';
    delete material.alphaCutoff;
  } else {
    pbr.baseColorTexture.index = mapTexture(pbr.baseColorTexture.index, name === 'Iris' && !process.argv.includes('--source-eyes'));
  }
  gltf.materials.push(material);
  return gltf.materials.length - 1;
}

function turn(value) {
  value[0] *= -1;
  value[2] *= -1;
  return value;
}
// VRM 0.x faces -Z. A 180-degree Y rotation baked into vertices, local
// transforms and inverse binds preserves the original skinned pose.
for (const node of gltf.nodes) {
  if (node.translation) turn(node.translation);
  if (node.rotation) turn(node.rotation);
}
// VRM 1.0 names the first two thumb segments metacarpal and proximal.
for (const { bone, node } of vrm.humanoid.humanBones) {
  const name = bone.endsWith('ThumbProximal') ? bone.replace('Proximal', 'Metacarpal')
    : bone.endsWith('ThumbIntermediate') ? bone.replace('Intermediate', 'Proximal') : bone;
  gltf.nodes[node].name = name;
}
for (const skin of source.skins) {
  const matrices = new Float32Array(readAccessor(skin.inverseBindMatrices));
  const sign = [-1, 1, -1, 1];
  matrices.forEach((value, i) => { matrices[i] = value * sign[i % 4] * sign[Math.floor(i / 4) % 4]; });
  gltf.skins.push({ ...skin, inverseBindMatrices: appendAccessor(matrices, 'MAT4', 5126) });
}

const presetNames = {
  a: 'aa', i: 'ih', u: 'ou', e: 'ee', o: 'oh', joy: 'joy', angry: 'angry',
  fun: 'happy', sorrow: 'sad', blink: 'blink', blink_l: 'blinkLeft', blink_r: 'blinkRight',
};
const nativeNames = new Map(vrm.blendShapeMaster.blendShapeGroups
  .filter(group => group.binds.length === 1 && presetNames[group.presetName])
  .map(group => [group.binds[0].index, presetNames[group.presetName]]));
const identityNames = ['jawTaper', 'eyeScale', 'browTilt', 'pupilSize'];
function centerBySide(positions) {
  const offsets = positions.reduce((sides, xyz) => {
    sides[xyz[0] < 0 ? 0 : 1].push(xyz);
    return sides;
  }, [[], []]);
  return offsets.map(side => [0, 1, 2].map(axis => {
    if (!side.length) return 0;
    const coordinates = side.map(xyz => xyz[axis]);
    return (Math.min(...coordinates) + Math.max(...coordinates)) / 2;
  }));
}
const smooth = (low, high, value) => {
  const t = Math.max(0, Math.min(1, (value - low) / (high - low)));
  return t * t * (3 - 2 * t);
};
const eyeSurface = new Set(['Iris', 'Sclera', 'Lashes']);
const eyeCenters = [[-0.055, 1.549, 0.085], [0.055, 1.549, 0.085]];
function identityDelta(name, surface, [x, y, z], centers) {
  const side = x < 0 ? 0 : 1;
  const [eyeX, eyeY, eyeZ] = eyeCenters[side];
  const eyeFalloff = 1 - smooth(0.012, 0.047, Math.hypot(x - eyeX, y - eyeY));
  const faceFront = smooth(0.026, 0.075, z);
  if (name === 'jawTaper' && (surface === 'Face' || surface === 'Mouth')) {
    const jaw = smooth(1.395, 1.444, y) * (1 - smooth(1.468, 1.516, y));
    return [-x * 0.18 * jaw * faceFront, 0, 0];
  }
  if (name === 'eyeScale' && (eyeSurface.has(surface) || surface === 'Face')) {
    const weight = surface === 'Face' ? eyeFalloff * faceFront : 1;
    return [(x - eyeX) * 0.13 * weight, (y - eyeY) * 0.19 * weight, (z - eyeZ) * 0.025 * weight];
  }
  if (name === 'browTilt' && surface === 'Face') {
    const region = (1 - smooth(0.01, 0.03, Math.hypot(x - eyeX, y - 1.579))) * faceFront;
    return [0, (x - eyeX) * (side ? 0.28 : -0.28) * region, 0];
  }
  if (name === 'pupilSize' && (surface === 'Iris' || surface === 'EyeHighlight')) {
    const [cx, cy] = centers[side];
    return [(x - cx) * 0.22, (y - cy) * 0.22, 0];
  }
  return [0, 0, 0];
}

function buildSurface(first, surface, sourceIndices) {
  const remap = new Map();
  const indices = [];
  for (const index of sourceIndices) {
    if (!remap.has(index)) remap.set(index, remap.size);
    indices.push(remap.get(index));
  }
  const used = [...remap.keys()];
  const out = {
    attributes: {},
    indices: appendAccessor(new Uint16Array(indices), 'SCALAR', 5123, 34963),
    material: addMaterial(first.material, surface),
    mode: 4,
  };
  let positions;
  function subset(index, semantic, morph = false) {
    const sourceData = readAccessor(index);
    const { type, componentType } = source.accessors[index];
    const size = dimensions[type];
    const values = new sourceData.constructor(used.length * size);
    used.forEach((vertex, i) => {
      const value = [...sourceData.subarray(vertex * size, vertex * size + size)].map(component => morph && !Number.isFinite(component) ? 0 : component);
      values.set(semantic === 'POSITION' || semantic === 'NORMAL' ? turn(value) : value, i * size);
    });
    return { values, type, componentType };
  }
  for (const [semantic, index] of Object.entries(first.attributes)) {
    const { values, type, componentType } = subset(index, semantic);
    if (semantic === 'POSITION') positions = used.map((_, i) => [...values.subarray(i * 3, i * 3 + 3)]);
    out.attributes[semantic] = appendAccessor(values, type, componentType, 34962, semantic === 'POSITION');
  }
  const mesh = { name: surface, primitives: [out] };
  if (first.targets) {
    const names = first.extras.targetNames.map((name, index) => nativeNames.get(index) ?? name.split('_Fcl_').at(-1));
    const centers = centerBySide(positions);
    out.targets = first.targets.map(target => Object.fromEntries(Object.entries(target).map(([semantic, index]) => {
      const { values, type, componentType } = subset(index, semantic, true);
      return [semantic, appendAccessor(values, type, componentType, 34962, semantic === 'POSITION')];
    })));
    for (const name of identityNames) {
      const values = new Float32Array(positions.flatMap(xyz => identityDelta(name, surface, xyz, centers)));
      out.targets.push({ POSITION: appendAccessor(values, 'VEC3', 5126, 34962, true) });
    }
    mesh.extras = { targetNames: [...names, ...identityNames] };
  }
  return mesh;
}

// Eden's material 0 atlas combines skin, mouth, and eye components. The
// documented component indices refer to this checksum-verified VRM only.
const componentSurface = new Map([
  [0, 'Lashes'], [51, 'Lashes'], [102, 'Skin'], [116, 'Skin'],
  [142, 'Skin'], [146, 'Skin'], [166, 'Skin'], [170, 'Skin'],
  [714, 'Skin'], [736, 'Skin'], [1658, 'Face'], [2031, 'Face'],
  [2043, 'Face'], [2093, 'Lashes'], [2136, 'Mouth'], [2151, 'Mouth'],
  [2540, 'Face'], [2552, 'Face'], [2602, 'Lashes'], [2733, 'Lashes'],
  [2777, 'Lashes'], [2821, 'Mouth'], [2848, 'Mouth'], [2959, 'Mouth'],
  [2971, 'Mouth'], [3073, 'Iris'], [3145, 'Iris'],
  [3217, 'Sclera'], [3289, 'Sclera'],
]);
function partition(primitive) {
  const indices = readAccessor(primitive.indices);
  const groups = new Map();
  const parents = new Map();
  function root(vertex) {
    while (parents.get(vertex) !== vertex) vertex = parents.get(vertex);
    return vertex;
  }
  for (let i = 0; i < indices.length; i += 3) {
    const triangle = indices.subarray(i, i + 3);
    for (const vertex of triangle) if (!parents.has(vertex)) parents.set(vertex, vertex);
    const parent = Math.min(...triangle.map(root));
    for (const vertex of triangle) parents.set(root(vertex), parent);
  }
  for (let i = 0; i < indices.length; i += 3) {
    const triangle = indices.subarray(i, i + 3);
    const component = root(triangle[0]);
    const surface = primitive.material === 0 ? componentSurface.get(component)
      : primitive.material === 2 ? 'Hair'
      : component < 4473 ? 'Top' : component < 5080 ? 'Pants' : 'Shoes';
    if (!surface) throw new Error('Unmapped Eden surface component ' + component);
    if (!groups.has(surface)) groups.set(surface, []);
    groups.get(surface).push(...triangle);
  }
  return groups;
}
for (const [index, originalNode] of source.nodes.entries()) {
  if (originalNode.mesh === undefined) continue;
  const container = gltf.nodes[index];
  delete container.mesh;
  delete container.skin;
  container.name = 'EdenSurfaces';
  const scene = gltf.scenes[gltf.scene];
  scene.nodes = scene.nodes.filter(node => node !== index && source.nodes[node].name !== 'secondary');
  const primitives = source.meshes[originalNode.mesh].primitives;
  for (const primitive of primitives) {
    for (const [name, indices] of partition(primitive)) {
      const mesh = buildSurface(primitive, name, indices);
      scene.nodes.push(gltf.nodes.length);
      const partSlot = name === 'Hair' ? 'hair'
        : name === 'Skin' ? 'body' : name in cleanClothing ? 'garment' : 'head';
      gltf.nodes.push({ name, mesh: gltf.meshes.length, skin: originalNode.skin, extras: { surface: name, partSlot } });
      gltf.meshes.push(mesh);
    }
  }
}
gltf.buffers.push({ byteLength });
const json = Buffer.from(JSON.stringify(gltf));
const jsonPadding = Buffer.alloc((4 - json.length % 4) % 4, 0x20);
const header = Buffer.alloc(20);
header.write('glTF');
header.writeUInt32LE(2, 4);
header.writeUInt32LE(28 + json.length + jsonPadding.length + byteLength, 8);
header.writeUInt32LE(json.length + jsonPadding.length, 12);
header.write('JSON', 16);
const binaryHeader = Buffer.alloc(8);
binaryHeader.writeUInt32LE(byteLength);
binaryHeader.write('BIN\0', 4);
const glb = Buffer.concat([header, json, jsonPadding, binaryHeader, ...chunks]);
writeFileSync('.cache/open/base.glb', glb);
const pack = { id: 'open-v1', name: 'Anime Starter', source: sourceInfo, data: glb.toString('base64') };
writeFileSync('assets/open/base-pack.js', 'globalThis.AniCharacterOpenPack = ' + JSON.stringify(pack) + ';\n');
console.log('Prepared %s named skinned surfaces, %s bytes', gltf.meshes.length, glb.length);
