import { byteView } from './glb.mjs';

// MMD uses a left-handed Y-up coordinate system. A standard MMD unit is about 8 cm.
const METERS = 0.08;
const utf8 = new TextDecoder('utf-8'), utf16 = new TextDecoder('utf-16le'), sjis = new TextDecoder('shift_jis');

class Reader {
  constructor(input) {
    this.bytes = byteView(input);
    this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    this.offset = 0;
  }
  get remaining() { return this.bytes.length - this.offset; }
  skip(size) {
    if (!Number.isSafeInteger(size) || size < 0 || size > this.remaining) throw new Error('Truncated MMD record.');
    const start = this.offset;
    this.offset += size;
    return start;
  }
  u8() { return this.view.getUint8(this.skip(1)); }
  u16() { return this.view.getUint16(this.skip(2), true); }
  u32() { return this.view.getUint32(this.skip(4), true); }
  i32() { return this.view.getInt32(this.skip(4), true); }
  float() {
    const value = this.view.getFloat32(this.skip(4), true);
    if (!Number.isFinite(value)) throw new Error('The MMD model contains a nonfinite number.');
    return value;
  }
  floats(size) { return Array.from({ length: size }, () => this.float()); }
  index(width, signed = true) {
    if (width === 1) return signed ? this.view.getInt8(this.skip(1)) : this.u8();
    if (width === 2) return signed ? this.view.getInt16(this.skip(2), true) : this.u16();
    if (width === 4) return signed ? this.i32() : this.u32();
    throw new Error('Unknown MMD index width.');
  }
  count(count, minStride) {
    if (count < 0 || count > Math.floor(this.remaining / minStride)) throw new Error('Invalid MMD section length.');
    return count;
  }
  text(length = this.i32(), decoder = this.decoder) {
    const start = this.skip(length);
    let chunk = this.bytes.subarray(start, start + length);
    if (decoder === sjis) {
      const nul = chunk.indexOf(0);
      if (nul >= 0) chunk = chunk.subarray(0, nul);
    }
    return decoder.decode(chunk);
  }
  point(scale = METERS) { return [this.float() * scale, this.float() * scale, -this.float() * scale]; }
}

function arrays(count) {
  if (count < 3) throw new Error('The MMD file has no triangle mesh.');
  return {
    positions: new Float32Array(count * 3), normals: new Float32Array(count * 3), uv: new Float32Array(count * 2),
    joints: new Int32Array(count * 4), weights: new Float32Array(count * 4),
    materials: [], bones: [], morphs: [], warnings: new Set(),
  };
}

function vertex(r, model, index) {
  model.positions.set(r.point(), index * 3);
  const normal = r.point(1), length = Math.hypot(...normal);
  if (length > 1e-12) model.normals.set(normal.map(x => x / length), index * 3);
  else (model.missingNormals ??= new Set()).add(index);
  model.uv[index * 2] = r.float();
  model.uv[index * 2 + 1] = r.float();
}

function completeNormals(model) {
  if (!model.missingNormals?.size) return;
  const { positions: p, normals, indices } = model;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    if (![a, b, c].some(id => model.missingNormals.has(id))) continue;
    const u = [0, 1, 2].map(axis => p[b * 3 + axis] - p[a * 3 + axis]);
    const v = [0, 1, 2].map(axis => p[c * 3 + axis] - p[a * 3 + axis]);
    const area = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    for (const id of [a, b, c]) if (model.missingNormals.has(id)) {
      for (let k = 0; k < 3; k++) normals[3 * id + k] += area[k];
    }
  }
  for (const id of model.missingNormals) {
    const values = normals.subarray(3 * id, 3 * id + 3), length = Math.hypot(...values);
    if (length > 1e-12) for (let k = 0; k < 3; k++) values[k] /= length;
    else values.set([0, 1, 0]);
  }
}

function triangles(r, model, size, width) {
  r.count(size, width);
  if (!size || size % 3) throw new Error('The MMD file has an invalid triangle list.');
  const count = model.positions.length / 3;
  const indices = count > 65535 ? new Uint32Array(size) : new Uint16Array(size);
  for (let i = 0; i < size; i += 3) {
    const a = r.index(width, false), b = r.index(width, false), c = r.index(width, false);
    if (a >= count || b >= count || c >= count) throw new Error('An MMD triangle refers to a missing vertex.');
    indices[i] = a;
    indices[i + 1] = c;
    indices[i + 2] = b;
  }
  model.indices = indices;
}

function pmxBones(r, size) {
  const result = [];
  for (let i = 0, n = r.count(r.i32(), 20); i < n; i++) {
    const name = r.text(), english = r.text(), position = r.point();
    const parent = r.index(size), layer = r.i32(), flags = r.u16();
    r.skip(flags & 1 ? size : 12);
    if (flags & 0x300) r.skip(size + 4);
    if (flags & 0x400) r.skip(12);
    if (flags & 0x800) r.skip(24);
    if (flags & 0x2000) r.skip(4);
    if (flags & 0x20) {
      r.skip(size + 8);
      for (let j = 0, links = r.count(r.i32(), size + 1); j < links; j++) {
        r.skip(size);
        if (r.u8()) r.skip(24);
      }
    }
    result.push({ name, english, position, parent, layer, flags });
  }
  return result;
}

function pmxMorphs(r, model, sizes) {
  const { vi, bi, mi, moi, ri } = sizes;
  const strides = [moi + 4, vi + 12, bi + 28, vi + 16, vi + 16, vi + 16, vi + 16, vi + 16, mi + 113, moi + 4, ri + 25];
  const other = new Set();
  for (let i = 0, n = r.count(r.i32(), 14); i < n; i++) {
    const name = r.text(), english = r.text(), panel = r.u8(), kind = r.u8();
    if (kind >= strides.length) throw new Error(`Unknown PMX morph type ${kind}.`);
    const offsets = r.count(r.i32(), strides[kind]);
    const morph = { name, english, panel, kind };
    if (kind === 1) {
      morph.ids = new Uint32Array(offsets);
      morph.values = new Float32Array(offsets * 3);
      for (let j = 0; j < offsets; j++) {
        morph.ids[j] = r.index(vi, false);
        if (morph.ids[j] >= model.positions.length / 3) throw new Error('A PMX morph refers to a missing vertex.');
        morph.values.set(r.point(), j * 3);
      }
    } else if (kind === 0 || kind === 9) {
      morph.members = Array.from({ length: offsets }, () => [r.index(moi), r.float()]);
    } else {
      if (offsets) other.add(['', '', 'bone', 'UV', 'UV', 'UV', 'UV', 'UV', 'material', '', 'physics'][kind]);
      r.skip(offsets * strides[kind]);
    }
    model.morphs.push(morph);
  }
  if (other.size) model.warnings.add(`MMD ${[...other].join(', ')} morphs are outside the glTF vertex morph format.`);
}

function pmx(r) {
  if (r.text(4, utf8) !== 'PMX ') throw new Error('Expected a PMX model.');
  const version = r.float(), length = r.u8();
  if ((Math.abs(version - 2) > .001 && Math.abs(version - 2.1) > .001) || length < 8) throw new Error('Choose a PMX 2.0 or 2.1 model.');
  const encoding = r.u8(), extraUV = r.u8();
  const vi = r.u8(), ti = r.u8(), mi = r.u8(), bi = r.u8(), moi = r.u8(), ri = r.u8();
  if (encoding > 1 || extraUV > 4 || ![vi, ti, mi, bi, moi, ri].every(x => [1, 2, 4].includes(x))) throw new Error('Invalid PMX header.');
  r.decoder = encoding === 0 ? utf16 : utf8;
  r.skip(length - 8);
  const name = r.text(), english = r.text(), comment = r.text(), englishComment = r.text();
  const count = r.count(r.i32(), 37 + bi + extraUV * 16), model = arrays(count);
  model.meta = { name, english, comment, englishComment, format: 'PMX', version: Number(version.toFixed(1)), metersPerUnit: METERS };
  for (let i = 0; i < count; i++) {
    vertex(r, model, i);
    r.skip(extraUV * 16);
    const kind = r.u8(), start = i * 4;
    const influences = [1, 2, 4, 2, 4][kind];
    if (!influences) throw new Error(`Unknown PMX skinning method ${kind}.`);
    for (let j = 0; j < influences; j++) model.joints[start + j] = r.index(bi);
    if (influences === 1) model.weights[start] = 1;
    else if (influences === 2) {
      model.weights[start] = r.float();
      model.weights[start + 1] = 1 - model.weights[start];
      if (kind === 3) r.skip(36);
    } else model.weights.set(r.floats(4), start);
    if (kind >= 3) model.warnings.add('SDEF and QDEF skinning use the original joint weights with glTF linear skinning.');
    r.skip(4);
  }
  triangles(r, model, r.i32(), vi);
  const textures = Array.from({ length: r.count(r.i32(), 4) }, () => r.text());
  for (let i = 0, n = r.count(r.i32(), 65); i < n; i++) {
    const matName = r.text(), matEnglish = r.text(), color = r.floats(4);
    const specular = r.floats(3), shininess = r.float(), ambient = r.floats(3);
    const flags = r.u8(), edgeColor = r.floats(4), edgeSize = r.float();
    const texture = r.index(ti), sphere = r.index(ti), sphereMode = r.u8(), sharedToon = r.u8();
    const toon = sharedToon ? r.u8() : r.index(ti);
    const memo = r.text(), size = r.i32();
    if (texture >= textures.length) throw new Error('A PMX material refers to a missing texture record.');
    model.materials.push({
      name: matName || matEnglish || `Material ${i + 1}`, color, texture: textures[texture], size, doubleSided: Boolean(flags & 1),
      extras: { english: matEnglish, specular, shininess, ambient, flags, edgeColor, edgeSize, sphere: textures[sphere],
        sphereMode, toon: sharedToon ? toon : textures[toon], sharedToon: Boolean(sharedToon), memo },
    });
  }
  model.bones = pmxBones(r, bi);
  pmxMorphs(r, model, { vi, bi, mi, moi, ri });
  for (let i = 0, n = r.count(r.i32(), 13); i < n; i++) {
    r.text(); r.text(); r.skip(1);
    for (let j = 0, entries = r.count(r.i32(), 2); j < entries; j++) r.skip(r.u8() ? moi : bi);
  }
  const rigidBodies = r.count(r.i32(), bi + 69);
  for (let i = 0; i < rigidBodies; i++) { r.text(); r.text(); r.skip(bi + 61); }
  const joints = r.count(r.i32(), 105 + ri * 2);
  for (let i = 0; i < joints; i++) { r.text(); r.text(); r.skip(97 + ri * 2); }
  model.meta.rigidBodies = rigidBodies;
  model.meta.physicsJoints = joints;
  if (version > 2.05 && r.remaining >= 4) model.meta.softBodies = r.i32();
  return model;
}

function pmd(r) {
  if (r.text(3, utf8) !== 'Pmd' || Math.abs(r.float() - 1) > .001) throw new Error('Choose a PMD 1.0 model.');
  r.decoder = sjis;
  const name = r.text(20), comment = r.text(256);
  const count = r.count(r.u32(), 38), model = arrays(count);
  model.meta = { name, comment, format: 'PMD', version: 1, metersPerUnit: METERS };
  for (let i = 0; i < count; i++) {
    vertex(r, model, i);
    const start = i * 4;
    model.joints[start] = r.u16();
    model.joints[start + 1] = r.u16();
    model.weights[start] = r.u8() / 100;
    model.weights[start + 1] = 1 - model.weights[start];
    r.skip(1);
  }
  triangles(r, model, r.u32(), 2);
  for (let i = 0, n = r.count(r.u32(), 70); i < n; i++) {
    const color = r.floats(4), shininess = r.float(), specular = r.floats(3), ambient = r.floats(3);
    const toon = r.u8(), edge = r.u8(), size = r.u32(), paths = r.text(20).split('*').filter(Boolean);
    const texture = paths.find(path => !/\.sp[ah]$/i.test(path)), sphere = paths.find(path => /\.sp[ah]$/i.test(path));
    model.materials.push({ name: `Material ${i + 1}`, color, size, texture, doubleSided: color[3] < 1,
      extras: { specular, shininess, ambient, toon, edge, sphere } });
  }
  for (let i = 0, n = r.count(r.u16(), 39); i < n; i++) {
    const boneName = r.text(20), parent = r.u16(), tail = r.u16(), type = r.u8(), ik = r.u16(), position = r.point();
    model.bones.push({ name: boneName, parent: parent === 65535 ? -1 : parent, position, tail, type, ik });
  }
  for (let i = 0, n = r.count(r.u16(), 11); i < n; i++) {
    r.skip(4);
    const links = r.u8();
    r.skip(6 + links * 2);
  }
  let base;
  const sourceMorphs = [];
  for (let i = 0, n = r.count(r.u16(), 25); i < n; i++) {
    const morphName = r.text(20), size = r.u32(), kind = r.u8();
    r.count(size, 16);
    const ids = new Uint32Array(size), values = new Float32Array(size * 3);
    for (let j = 0; j < size; j++) { ids[j] = r.u32(); values.set(r.point(), j * 3); }
    if (kind === 0) base = ids;
    else sourceMorphs.push({ name: morphName, ids, values, kind: 1, panel: kind });
  }
  for (const morph of sourceMorphs) {
    for (let i = 0; i < morph.ids.length; i++) {
      const vertex = base?.[morph.ids[i]];
      if (vertex === undefined || vertex >= count) throw new Error('A PMD morph refers to a missing base vertex.');
      morph.ids[i] = vertex;
    }
    model.morphs.push(morph);
  }
  r.skip(r.u8() * 2);
  const displayGroups = r.u8();
  r.skip(displayGroups * 50);
  r.skip(r.u32() * 3);
  if (r.remaining && r.u8()) {
    model.meta.english = r.text(20);
    model.meta.englishComment = r.text(256);
    for (const bone of model.bones) bone.english = r.text(20);
    for (const morph of model.morphs) morph.english = r.text(20);
    r.skip(displayGroups * 50);
  }
  if (r.remaining) {
    const toons = Array.from({ length: 10 }, () => r.text(100));
    for (const mat of model.materials) mat.extras.toonReference = toons[mat.extras.toon];
  }
  if (r.remaining) {
    model.meta.rigidBodies = r.u32();
    r.skip(model.meta.rigidBodies * 83);
    model.meta.physicsJoints = r.u32();
    r.skip(model.meta.physicsJoints * 124);
  }
  return model;
}

/** Decode the PMX/PMD geometry, material groups, original rig and facial deltas. */
export function readMmd(bytes, format) {
  const reader = new Reader(bytes);
  const model = format === 'pmx' ? pmx(reader) : pmd(reader);
  let covered = 0;
  for (const material of model.materials) {
    if (material.size < 0 || material.size % 3) throw new Error('Invalid MMD material triangle count.');
    covered += material.size;
  }
  if (covered !== model.indices.length) throw new Error('The MMD materials do not cover the mesh triangles.');
  completeNormals(model);
  return model;
}
