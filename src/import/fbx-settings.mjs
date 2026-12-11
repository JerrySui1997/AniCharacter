import { Matrix4 } from 'three';

const decoder = new TextDecoder();
const settings = new Set(['CoordAxis', 'CoordAxisSign', 'UpAxis', 'UpAxisSign', 'FrontAxis', 'FrontAxisSign', 'UnitScaleFactor']);
const metadata = new Set(['Title', 'Author', 'Copyright', 'Comment', 'Creator']);

/** Recover axes/credits and retain the authored texture directory through Three's FBX reader. */
export function readFbxSource(bytes) {
  const metadataValues = {};
  let source = bytes;
  if (!decoder.decode(bytes.subarray(0, 20)).startsWith('Kaydara FBX Binary')) {
    const text = decoder.decode(bytes);
    const globals = /^GlobalSettings\s*:\s*\{([\s\S]*?)^\}/m.exec(text)?.[1] ?? '';
    for (const match of globals.matchAll(/^\s*P:\s*"([^"]+)"[^\r\n]+,\s*([-+.\deE]+)\s*$/gm)) {
      if (settings.has(match[1])) metadataValues[match[1]] = Number(match[2]);
    }
    const header = /^FBXHeaderExtension\s*:\s*\{([\s\S]*?)^\}/m.exec(text)?.[1] ?? '';
    for (const match of header.matchAll(/^\s*(Title|Author|Copyright|Comment|Creator):\s*"([^"]*)"/gm)) metadataValues[match[1]] = match[2];
    const fixed = text.replace(/^(\s*(?:RelativeFilename|Filename):\s*")([^"]*)"/gim, (_, prefix, filename) =>
      prefix + filename.replaceAll('\\', '/') + '"');
    if (fixed !== text) source = new TextEncoder().encode(fixed);
    return { metadata: metadataValues, bytes: source };
  }
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = data.getUint32(23, true) >= 7500 ? 8 : 4, header = width * 3 + 1;
  const word = offset => width === 8 ? Number(data.getBigUint64(offset, true)) : data.getUint32(offset, true);
  function properties(offset, end) {
    const values = [];
    while (offset < end) {
      const type = String.fromCharCode(bytes[offset++]);
      if (type === 'S') {
        const n = data.getUint32(offset, true);
        if (offset + 4 + n > end) throw new Error('Invalid FBX metadata string.');
        values.push(decoder.decode(bytes.subarray(offset + 4, offset + 4 + n)));
        offset += 4 + n;
      } else {
        const value = { I: ['getInt32', 4], L: ['getBigInt64', 8], D: ['getFloat64', 8], F: ['getFloat32', 4],
          Y: ['getInt16', 2], C: ['getUint8', 1] }[type];
        if (!value) break;
        values.push(Number(data[value[0]](offset, true)));
        offset += value[1];
      }
    }
    return values;
  }
  const branches = new Set(['GlobalSettings', 'Properties70', 'Properties60', 'FBXHeaderExtension', 'SceneInfo', 'MetaData']);
  function visit(offset, limit, parent) {
    while (offset + header <= limit) {
      const end = word(offset);
      if (!end) break;
      const size = word(offset + width * 2), nameSize = bytes[offset + header - 1], start = offset + header;
      const name = decoder.decode(bytes.subarray(start, start + nameSize));
      const props = start + nameSize, children = props + size;
      if (end > limit || end < children || end <= offset) throw new Error('Invalid FBX node bounds.');
      if (name === 'P' && /^Properties/.test(parent)) {
        const list = properties(props, children);
        if (settings.has(list[0])) metadataValues[list[0]] = list.at(-1);
      } else if (metadata.has(name) && (parent === 'MetaData' || parent === 'FBXHeaderExtension')) {
        metadataValues[name] = properties(props, children)[0];
      } else if (parent === 'Video' && /^(RelativeFilename|Filename)$/i.test(name) && bytes[props] === 83) {
        const first = props + 5, last = first + data.getUint32(props + 1, true);
        if (last > children) throw new Error('Invalid FBX image path.');
        // Replacing a separator in place preserves every binary record's byte length.
        for (let i = first; i < last; i++) if (bytes[i] === 92) {
          if (source === bytes) source = bytes.slice();
          source[i] = 47;
        }
      } else if (branches.has(name) || (name === 'Objects' && !parent) || (name === 'Video' && parent === 'Objects')) {
        visit(children, end, name);
      }
      offset = end;
    }
  }
  visit(27, bytes.length, '');
  return { metadata: metadataValues, bytes: source };
}

/** Express the source axis basis and declared centimeters per unit in glTF meters. */
export function fbxBasis(settings) {
  const axes = [settings.CoordAxis ?? 0, settings.UpAxis ?? 1, settings.FrontAxis ?? 2];
  // FBX encodes the axis facing the viewer as FrontAxis (opposite camera forward).
  const signs = [settings.CoordAxisSign ?? 1, settings.UpAxisSign ?? 1, settings.FrontAxisSign ?? 1];
  const meters = (settings.UnitScaleFactor ?? 1) / 100;
  if (new Set(axes).size !== 3 || !axes.every(x => [0, 1, 2].includes(x)) || !signs.every(x => x === -1 || x === 1) ||
      !Number.isFinite(meters) || meters <= 0) throw new Error('Invalid FBX units or coordinate axes.');
  const elements = Array(16).fill(0);
  for (let i = 0; i < 3; i++) elements[i * 4 + axes[i]] = signs[i] * meters;
  elements[15] = 1;
  return new Matrix4().set(...elements);
}
