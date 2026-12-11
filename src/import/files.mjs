import { LoadingManager, Texture, TextureLoader } from 'three';
import { TGALoader } from 'three/addons/loaders/TGALoader.js';

export const whitePixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4ZkAAAAASUVORK5CYII=';

export const extension = name => /\.([^./\\]+)$/.exec(name)?.[1].toLowerCase() ?? '';
export const filePath = file => file.webkitRelativePath || file.name;
export const directory = path => path.replaceAll('\\', '/').replace(/[^/]*$/, '');

function normalized(path) {
  try { path = decodeURIComponent(path); } catch { /* Filenames may contain literal percent signs. */ }
  const result = [];
  for (const part of path.replaceAll('\\', '/').normalize('NFC').toLowerCase().split('/')) {
    if (part === '..') result.pop();
    else if (part && part !== '.') result.push(part);
  }
  return result.join('/');
}

/** Resolve references exclusively against the files chosen for this import. */
export class LocalFiles {
  constructor(files, primary) {
    this.primary = primary;
    this.files = files.filter(file => file !== primary);
    this.base = directory(filePath(primary));
    this.warnings = new Set();
  }

  find(reference, base = this.base) {
    const target = normalized(reference);
    const relative = normalized(base + reference);
    const byPath = path => this.files.filter(file => normalized(filePath(file)) === path);
    let matches = byPath(relative);
    if (!matches.length && target !== relative) matches = byPath(target);
    if (!matches.length) {
      const targetParts = target.split('/');
      let longest = 0;
      for (const file of this.files) {
        const path = normalized(filePath(file)).split('/');
        let overlap = 0;
        while (overlap < Math.min(targetParts.length, path.length) && targetParts.at(-overlap - 1) === path.at(-overlap - 1)) overlap++;
        if (!overlap || overlap < longest) continue;
        if (overlap > longest) { longest = overlap; matches = []; }
        matches.push(file);
      }
    }
    if (matches.length > 1) throw new Error(`Several selected files match "${reference}". Select the matching companion file only.`);
    return matches[0];
  }

  missing(reference) {
    this.warnings.add(`Missing companion file "${reference}".`);
  }
}

export function dataBytes(uri) {
  const comma = uri.indexOf(',');
  if (comma < 0) throw new Error('Invalid embedded data URI.');
  const payload = uri.slice(comma + 1);
  if (/;base64/i.test(uri.slice(0, comma))) return Uint8Array.from(atob(payload), c => c.charCodeAt(0));
  const values = [];
  for (let i = 0; i < payload.length; i++) {
    if (payload[i] === '%' && /^[\da-f]{2}$/i.test(payload.slice(i + 1, i + 3))) {
      values.push(parseInt(payload.slice(i + 1, i + 3), 16));
      i += 2;
    } else values.push(payload.charCodeAt(i));
  }
  return Uint8Array.from(values);
}

/** Track image loads started synchronously by Three's OBJ/FBX parsers. */
export function textureManager(files) {
  const manager = new LoadingManager();
  const urls = new Map();
  const embedded = new Set();
  const descriptions = new Map();
  const failures = new Set();
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  manager.onLoad = finish;
  manager.onError = url => failures.add(descriptions.get(url) || 'embedded image');
  function localLoader(loader) {
    const load = loader.load.bind(loader);
    loader.load = (url, ...callbacks) => {
      if (!/^(data|blob):/i.test(url) && !files.find((loader.path || '') + url)) {
        files.missing(url);
        const absent = new Texture();
        absent.userData.missingCompanion = url;
        return absent;
      }
      return load(url, ...callbacks);
    };
    return loader;
  }
  manager.addHandler(/\.tga$/i, localLoader(new TGALoader(manager)));
  manager.addHandler(/./, localLoader(new TextureLoader(manager)));
  manager.setURLModifier(url => {
    if (/^data:/i.test(url)) return url;
    if (/^blob:/i.test(url)) {
      // FBXLoader generates object URLs for its own embedded images.
      embedded.add(url);
      return url;
    }
    const file = files.find(url);
    if (!file) throw new Error(`Unresolved companion file "${url}".`);
    if (!urls.has(file)) {
      const objectURL = URL.createObjectURL(file);
      urls.set(file, objectURL);
      descriptions.set(objectURL, file.name);
    }
    return urls.get(file);
  });
  const token = 'local character';
  manager.itemStart(token);
  return {
    manager,
    async ready() {
      manager.itemEnd(token);
      await pending;
      if (failures.size) throw new Error(`Could not decode the selected texture: ${[...failures].join(', ')}.`);
    },
    dispose() {
      for (const url of [...urls.values(), ...embedded]) URL.revokeObjectURL(url);
    },
  };
}

/** Return embedded glTF image bytes, converting native bitmap formats in memory. */
export async function portableImage(file, keepExtended = false) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    let alpha = bytes[25] === 4 || bytes[25] === 6;
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let offset = 8; !alpha && offset + 12 <= bytes.length;) {
      const type = header.getUint32(offset + 4);
      if (type === 0x74524e53) alpha = true; // tRNS
      if (type === 0x49444154) break; // IDAT
      offset += header.getUint32(offset) + 12;
    }
    return { bytes, mimeType: 'image/png', alpha };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return { bytes, mimeType: 'image/jpeg', alpha: false };
  if (keepExtended) {
    const header = new TextDecoder().decode(bytes.subarray(0, 16));
    if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') return { bytes, mimeType: 'image/webp' };
    if (header.slice(4, 12).match(/^ftypavi[fs]$/)) return { bytes, mimeType: 'image/avif' };
    if (bytes[0] === 0xab && header.includes('KTX 20')) return { bytes, mimeType: 'image/ktx2' };
  }
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (extension(file.name) === 'tga') {
    const { data, width, height } = new TGALoader().parse(bytes.buffer);
    canvas.width = width;
    canvas.height = height;
    context.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
  } else {
    const bitmap = await createImageBitmap(file);
    try {
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      context.drawImage(bitmap, 0, 0);
    } finally { bitmap.close(); }
  }
  const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!png) throw new Error(`Could not decode texture "${file.name}".`);
  return { bytes: new Uint8Array(await png.arrayBuffer()), mimeType: 'image/png', alpha: true };
}
