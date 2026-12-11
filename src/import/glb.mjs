import { dataBytes, portableImage, whitePixel } from './files.mjs';

const MAGIC = 0x46546c67, JSON_CHUNK = 0x4e4f534a, BIN_CHUNK = 0x004e4942;
const aligned = length => Math.ceil(length / 4) * 4;

export function byteView(input) {
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new Error('Choose a binary GLB 2.0 character.');
}

export function asArrayBuffer(input) {
  const bytes = byteView(input);
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
}

/** Read chunk boundaries before allowing any glTF resource requests. */
export function readGlb(input) {
  const bytes = byteView(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 20 || view.getUint32(0, true) !== MAGIC || view.getUint32(4, true) !== 2 ||
      view.getUint32(8, true) !== bytes.length || view.getUint32(16, true) !== JSON_CHUNK) {
    throw new Error('Choose a valid binary GLB 2.0 or VRM file.');
  }
  let json, binary;
  for (let offset = 12; offset < bytes.length;) {
    if (offset + 8 > bytes.length) throw new Error('Truncated GLB chunk header.');
    const size = view.getUint32(offset, true), type = view.getUint32(offset + 4, true);
    if (size % 4 || offset + 8 + size > bytes.length) throw new Error('Invalid GLB chunk length.');
    const chunk = bytes.subarray(offset + 8, offset + 8 + size);
    if (type === JSON_CHUNK) {
      if (json || offset !== 12) throw new Error('Invalid GLB manifest order.');
      json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(chunk));
    } else if (type === BIN_CHUNK) {
      if (binary) throw new Error('The GLB has two binary chunks.');
      binary = chunk;
    }
    offset += size + 8;
  }
  if (json?.asset?.version !== '2.0') throw new Error('The character must use glTF 2.0.');
  return { bytes, json, binary };
}

/** Collect aligned views without repeatedly copying a large character mesh. */
export class GlbWriter {
  constructor(json) {
    this.json = json;
    this.chunks = [];
    this.length = 0;
  }

  append(data) {
    const bytes = byteView(data);
    const offset = aligned(this.length);
    this.chunks.push([offset, bytes]);
    this.length = offset + bytes.byteLength;
    return offset;
  }

  view(data, target) {
    const views = this.json.bufferViews ??= [];
    const view = { buffer: 0, byteOffset: this.append(data), byteLength: data.byteLength };
    if (target) view.target = target;
    return views.push(view) - 1;
  }

  finish(tailBuffers = [], primaryMetadata = {}) {
    if (this.length) {
      const { uri, ...primary } = primaryMetadata;
      this.json.buffers = [{ ...primary, byteLength: this.length }, ...tailBuffers];
    }
    const manifest = new TextEncoder().encode(JSON.stringify(this.json));
    const jsonSize = aligned(manifest.length);
    const binSize = aligned(this.length);
    const bytes = new Uint8Array(20 + jsonSize + (binSize ? 8 + binSize : 0));
    const view = new DataView(bytes.buffer);
    [MAGIC, 2, bytes.length, jsonSize, JSON_CHUNK].forEach((word, i) => view.setUint32(i * 4, word, true));
    bytes.set(manifest, 20);
    bytes.fill(0x20, 20 + manifest.length, 20 + jsonSize);
    if (binSize) {
      view.setUint32(20 + jsonSize, binSize, true);
      view.setUint32(24 + jsonSize, BIN_CHUNK, true);
      for (const [offset, chunk] of this.chunks) bytes.set(chunk, 28 + jsonSize + offset);
    }
    return bytes;
  }
}

const external = entry => entry.uri !== undefined && !(typeof entry.uri === 'string' && /^data:/i.test(entry.uri));

export function requireEmbedded(json) {
  for (const entry of [...(json.buffers ?? []), ...(json.images ?? [])]) {
    if (external(entry)) throw new Error(`Character resource "${entry.uri}" is missing from the saved model.`);
  }
}

/** Embed selected sidecars and keep every original index, node and extension reference. */
export async function embedGlb(input, files) {
  const { bytes, json, binary } = readGlb(input);
  const buffers = json.buffers ?? [], images = json.images ?? [];
  const virtual = buffer => !buffer.uri && json.extensionsRequired?.includes('EXT_meshopt_compression') &&
    buffer.extensions?.EXT_meshopt_compression?.fallback === true;
  for (const [index, buffer] of buffers.entries()) {
    if (!Number.isSafeInteger(buffer.byteLength) || buffer.byteLength < 1) throw new Error('Invalid GLB buffer size.');
    if (buffer.uri === undefined && !virtual(buffer) && (index !== 0 || !binary || buffer.byteLength > binary.length ||
        binary.length - buffer.byteLength > 3)) throw new Error('The GLB mesh buffer is missing or truncated.');
  }
  if (![...buffers, ...images].some(external)) return bytes;
  const writer = new GlbWriter(json);
  const locations = [], tail = [];
  for (const buffer of buffers) {
    if (virtual(buffer)) {
      locations.push({ offset: 0, buffer: tail.push(buffer) });
      continue;
    }
    let data = binary;
    if (external(buffer)) {
      const file = files.find(buffer.uri);
      if (!file) throw new Error(`Select the companion mesh buffer "${buffer.uri}" with this character.`);
      data = new Uint8Array(await file.arrayBuffer());
    } else if (buffer.uri !== undefined) data = dataBytes(buffer.uri);
    if (!data || data.length < buffer.byteLength) throw new Error('The GLB mesh buffer is truncated.');
    locations.push({ offset: writer.append(data.subarray(0, buffer.byteLength)), buffer: 0 });
  }
  for (const view of json.bufferViews ?? []) {
    for (const reference of [view, view.extensions?.EXT_meshopt_compression].filter(Boolean)) {
      const location = locations[reference.buffer];
      if (!location) throw new Error('A GLB view references an unknown buffer.');
      reference.byteOffset = (reference.byteOffset ?? 0) + location.offset;
      reference.buffer = location.buffer;
    }
  }
  for (const image of images.filter(external)) {
    const file = files.find(image.uri);
    let resource;
    if (file) {
      resource = await portableImage(file, true);
    } else {
      files.missing(image.uri);
      resource = { bytes: dataBytes(whitePixel), mimeType: 'image/png' };
    }
    image.name ??= image.uri;
    image.bufferView = writer.view(resource.bytes);
    image.mimeType = resource.mimeType;
    delete image.uri;
  }
  return writer.finish(tail);
}
