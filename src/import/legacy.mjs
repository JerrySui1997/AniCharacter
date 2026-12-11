import { CanvasTexture, Color, Group, MeshPhysicalMaterial, SRGBColorSpace } from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { directory, extension, filePath, textureManager } from './files.mjs';
import { fbxBasis, readFbxSource } from './fbx-settings.mjs';

function objCredits(text) {
  return [...text.matchAll(/^\s*#\s*((?:copyright\b|©|author\b|license\b|created by\b).*?)\s*$/gim)].map(match => match[1]);
}

async function parseObj(bytes, files, manager) {
  const content = new TextDecoder().decode(bytes);
  const libraries = new Set(), creators = [];
  for (const match of content.matchAll(/^\s*mtllib\s+([^\r\n#]+)/gim)) {
    const path = match[1].trim().replace(/^"(.*)"$/, '$1');
    if (files.find(path)) libraries.add(path);
    else {
      const names = path.match(/"[^"]+\.mtl"|[^"]*?\.mtl(?=\s|$)/gi) || [path];
      for (const name of names) libraries.add(name.trim().replace(/^"(.*)"$/, '$1'));
    }
  }
  // Some writers omit mtllib even when exporting a separate material library.
  if (!libraries.size) {
    const materialFiles = files.files.filter(f => extension(f.name) === 'mtl');
    const matching = files.find(files.primary.name.replace(/\.obj$/i, '.mtl')) || (materialFiles.length === 1 ? materialFiles[0] : null);
    if (matching) libraries.add(filePath(matching));
  }
  const credits = new Set(objCredits(content));
  for (const name of libraries) {
    const library = files.find(name);
    if (!library) { files.missing(name); continue; }
    const source = await library.text();
    for (const credit of objCredits(source)) credits.add(credit);
    // MTLLoader needs a space after its keyword, while OBJ tools also write tabs.
    const normalized = source.replace(/^(\s*\S+)\t+/gm, '$1 ');
    creators.push(new MTLLoader(manager).parse(normalized, directory(filePath(library))));
  }
  const parser = new OBJLoader(manager);
  if (creators.length) parser.setMaterials({ create(name) {
    const provider = creators.find(c => Object.hasOwn(c.materialsInfo, name));
    if (!provider && name) files.warnings.add(`The selected material libraries do not define "${name}".`);
    return provider?.create(name);
  } });
  return { root: parser.parse(content), metadata: { comments: [...credits] }, notice: [...credits].join('\n') };
}

function parseFbx(input, manager) {
  const { metadata, bytes } = readFbxSource(input);
  const buffer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
  const source = new FBXLoader(manager).parse(buffer, '');
  metadata.UnitScaleFactor ??= source.userData.unitScaleFactor ?? 1;
  const root = new Group();
  root.name = 'FBX coordinates';
  root.applyMatrix4(fbxBasis(metadata));
  root.add(source);
  root.animations = source.animations;
  source.traverse(object => { delete object.userData.transformData; });
  return { root, metadata, notice: [metadata.Author && `Author: ${metadata.Author}`, metadata.Copyright, metadata.Comment].filter(Boolean).join('\n') };
}

function textureCanvas(texture) {
  const image = texture.image;
  if (!image.data) return image;
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
  return canvas;
}

// glTF stores opacity in the base texture. Three's legacy materials use a separate green-channel map.
function mergedAlpha(diffuse, alpha) {
  const canvas = document.createElement('canvas'), mask = document.createElement('canvas');
  canvas.width = mask.width = diffuse?.image?.width || alpha.image.width;
  canvas.height = mask.height = diffuse?.image?.height || alpha.image.height;
  const color = canvas.getContext('2d'), opacity = mask.getContext('2d');
  color.fillStyle = '#fff';
  color.fillRect(0, 0, canvas.width, canvas.height);
  if (diffuse) color.drawImage(textureCanvas(diffuse), 0, 0, canvas.width, canvas.height);
  opacity.drawImage(textureCanvas(alpha), 0, 0, canvas.width, canvas.height);
  const pixels = color.getImageData(0, 0, canvas.width, canvas.height);
  const weights = opacity.getImageData(0, 0, canvas.width, canvas.height).data;
  for (let i = 0; i < weights.length; i += 4) pixels.data[i + 3] = Math.round(pixels.data[i + 3] * weights[i + 1] / 255);
  color.putImageData(pixels, 0, 0);
  const map = new CanvasTexture(canvas), settings = diffuse || alpha;
  map.wrapS = settings.wrapS; map.wrapT = settings.wrapT;
  map.offset.copy(settings.offset); map.repeat.copy(settings.repeat);
  map.rotation = settings.rotation; map.flipY = settings.flipY; map.colorSpace = SRGBColorSpace;
  return map;
}

function portableMaterials(root, files) {
  const cache = new Map(), bitmaps = new Map();
  function convert(material) {
    if (cache.has(material)) return cache.get(material);
    if (!material.isMeshPhongMaterial && !material.isMeshLambertMaterial) return material;
    for (const [key, value] of Object.entries(material)) {
      if (value?.isTexture && (!value.image?.width || (value.isDataTexture && !value.image.data))) {
        if (!value.userData.missingCompanion) files.warnings.add(`The texture "${value.name || key}" on "${material.name || 'Material'}" has no image.`);
        material[key] = null;
      } else if (value?.isDataTexture) {
        // Canvas drawing preserves flipY when the glTF writer encodes a TGA.
        if (!bitmaps.has(value)) {
          const map = new CanvasTexture(textureCanvas(value));
          map.offset.copy(value.offset); map.repeat.copy(value.repeat); map.rotation = value.rotation;
          map.wrapS = value.wrapS; map.wrapT = value.wrapT; map.flipY = value.flipY;
          map.colorSpace = value.colorSpace; map.name = value.name;
          bitmaps.set(value, map);
        }
        material[key] = bitmaps.get(value);
      }
    }
    const result = new MeshPhysicalMaterial({
      name: material.name, color: material.color, metalness: 0,
      roughness: Math.min(1, Math.pow(2 / (Math.max(0, material.shininess || 0) + 2), .25)),
      map: material.alphaMap ? mergedAlpha(material.map, material.alphaMap) : material.map,
      transparent: material.transparent || Boolean(material.alphaMap), opacity: material.opacity,
      side: material.side, emissive: material.emissive ?? new Color(0), emissiveMap: material.emissiveMap ?? null,
      normalMap: material.normalMap ?? null, aoMap: material.aoMap ?? null, vertexColors: material.vertexColors,
      flatShading: material.flatShading, specularColor: material.specular ?? new Color(1, 1, 1),
      specularColorMap: material.specularMap ?? null,
    });
    if (material.normalScale) result.normalScale.copy(material.normalScale);
    if (material.bumpMap || material.displacementMap) files.warnings.add(`The relief maps on "${material.name}" have no glTF material equivalent.`);
    cache.set(material, result);
    return result;
  }
  root.traverse(object => {
    if (object.isMesh) object.material = Array.isArray(object.material) ? object.material.map(convert) : convert(object.material);
  });
}

/** Resolve selected images, then embed OBJ or FBX geometry and clips into portable glTF. */
export async function convertLegacy(bytes, format, files, validate) {
  const textures = textureManager(files);
  try {
    const { root, metadata, notice } = format === 'obj' ? await parseObj(bytes, files, textures.manager) : parseFbx(bytes, textures.manager);
    await textures.ready();
    root.updateMatrixWorld(true);
    validate(root);
    portableMaterials(root, files);
    const exporter = new GLTFExporter();
    exporter.register(writer => ({ afterParse() {
      const json = writer.json;
      json.asset.extras = { ...json.asset.extras, [format]: metadata };
      if (notice) json.asset.copyright = notice;
      // FBX skin clusters may start at a non-root joint, or contain disjoint joint hierarchies.
      for (const skin of json.skins ?? []) delete skin.skeleton;
    } }));
    return new Uint8Array(await exporter.parseAsync(root, { binary: true, onlyVisible: false, animations: root.animations }));
  } finally { textures.dispose(); }
}
