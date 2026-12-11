import { asArrayBuffer, GlbWriter } from './glb.mjs';
import { dataBytes } from './files.mjs';

const EXTENSION = 'EXT_mesh_gpu_instancing';
const TRANSFORMS = new Map([['TRANSLATION', 'translation'], ['ROTATION', 'rotation'], ['SCALE', 'scale']]);

export function hasGpuInstances(json) {
  return json.nodes?.some(node => node.extensions?.[EXTENSION] !== undefined);
}

function values(attribute, index) {
  const data = Array.from({ length: attribute.itemSize }, (_, i) => attribute.getComponent(index, i));
  if (!data.every(Number.isFinite)) throw new Error('A GPU instance contains a nonfinite attribute.');
  return data;
}

function checkAttribute(name, definition) {
  if (!definition || !Number.isSafeInteger(definition.count) || definition.count < 1) {
    throw new Error(`Invalid GPU instance attribute "${name}".`);
  }
  if (name === 'ROTATION') {
    const valid = definition.componentType === 5126 || ([5120, 5122].includes(definition.componentType) && definition.normalized);
    if (definition.type !== 'VEC4' || !valid) throw new Error('GPU instance rotations must be quaternion vectors.');
  } else if (name === 'TRANSLATION' || name === 'SCALE') {
    if (definition.type !== 'VEC3' || definition.componentType !== 5126) throw new Error(`Invalid GPU instance ${name} vector.`);
  } else if (!name.startsWith('_')) throw new Error(`Unknown GPU instance transform "${name}".`);
}

function binaryWriter({ json, binary }) {
  const writer = new GlbWriter(json), [primary, ...tail] = json.buffers ?? [];
  if (primary?.uri) writer.append(dataBytes(primary.uri).subarray(0, primary.byteLength));
  else if (binary && primary && primary.byteLength <= binary.length) writer.append(binary.subarray(0, primary.byteLength));
  else if (primary) {
    // With a virtual meshopt buffer at index zero, reserve a real BIN buffer for new attributes.
    writer.append(new Uint8Array(4));
    for (const view of json.bufferViews ?? []) {
      view.buffer++;
      const compressed = view.extensions?.EXT_meshopt_compression;
      if (compressed) compressed.buffer++;
    }
    return { writer, finish: () => writer.finish([primary, ...tail]) };
  }
  return { writer, finish: () => writer.finish(tail, primary) };
}

/** Bake per-instance tint into linear vertex colors while retaining the original materials and textures. */
function colorVariants(writer, parser) {
  const json = writer.json, coloredMeshes = new Map(), coloredAttributes = new Map(), variants = new Map();
  async function coloredAttribute(primitive, tint) {
    const sourceId = primitive.attributes.COLOR_0;
    const count = json.accessors?.[primitive.attributes.POSITION]?.count;
    if (!count) throw new Error('A GPU instance color needs a mesh position attribute.');
    const key = [sourceId, count, ...tint].join('|');
    if (coloredAttributes.has(key)) return coloredAttributes.get(key);
    const source = sourceId === undefined ? null : await parser.getDependency('accessor', sourceId);
    if (source && (![3, 4].includes(source.itemSize) || source.count !== count)) throw new Error('Invalid source vertex colors on a GPU instance.');
    const width = Math.max(tint.length, source?.itemSize ?? 3), data = new Float32Array(count * width);
    for (let i = 0; i < count; i++) for (let j = 0; j < width; j++) {
      data[i * width + j] = (j < (source?.itemSize ?? 0) ? source.getComponent(i, j) : 1) * (tint[j] ?? 1);
    }
    const id = json.accessors.push({ bufferView: writer.view(data, 34962), componentType: 5126, type: 'VEC' + width, count }) - 1;
    coloredAttributes.set(key, id);
    return id;
  }
  return { variants, async mesh(meshId, tint) {
    if (tint === undefined) return meshId;
    if (!Array.isArray(tint) || ![3, 4].includes(tint.length) || !tint.every(x => x >= 0 && x <= 1)) throw new Error('GPU instance colors must be normalized RGB or RGBA.');
    if (tint.every(x => x === 1)) return meshId;
    const key = [meshId, ...tint].join('|');
    if (coloredMeshes.has(key)) return coloredMeshes.get(key);
    const mesh = structuredClone(json.meshes[meshId]);
    for (const primitive of mesh.primitives) primitive.attributes.COLOR_0 = await coloredAttribute(primitive, tint);
    const index = json.meshes.push(mesh) - 1;
    coloredMeshes.set(key, index);
    if (!variants.has(meshId)) variants.set(meshId, []);
    variants.get(meshId).push(index);
    return index;
  } };
}

function duplicateReferences(entries, key, instances, preserveOriginal = false) {
  if (!entries) return entries;
  return entries.flatMap(entry => {
    const ids = instances.get(entry[key]);
    if (!ids) return [entry];
    return [...(preserveOriginal ? [entry] : []), ...ids.map(id => ({ ...entry, [key]: id }))];
  });
}

function remapBindings(json, children, variants) {
  for (const clip of json.animations ?? []) {
    clip.channels = clip.channels.flatMap(channel => {
      const { target } = channel, instances = children.get(target.node);
      if (instances && target.path === 'weights') return instances.map(node => ({ ...channel, target: { ...target, node } }));
      const pointer = target.extensions?.KHR_animation_pointer?.pointer;
      if (!pointer) return [channel];
      const match = /^\/(nodes|meshes)\/(\d+)(\/.*)$/.exec(pointer);
      if (!match) return [channel];
      const [, resource, id, suffix] = match;
      if (resource === 'nodes' && children.has(+id) && suffix.startsWith('/extensions/' + EXTENSION)) {
        throw new Error('Animated GPU instance attributes cannot be converted into static instance transforms.');
      }
      const replacements = resource === 'nodes' ? children.get(+id) : variants.get(+id);
      if (!replacements || !/^\/weights(?:\/|$)/.test(suffix)) return [channel];
      return [...(resource === 'meshes' ? [channel] : []), ...replacements.map(index => {
        const copy = structuredClone(channel);
        copy.target.extensions.KHR_animation_pointer.pointer = '/' + resource + '/' + index + suffix;
        return copy;
      })];
    });
  }
  const vrm = json.extensions?.VRMC_vrm, legacy = json.extensions?.VRM;
  if (vrm?.firstPerson?.meshAnnotations) vrm.firstPerson.meshAnnotations = duplicateReferences(vrm.firstPerson.meshAnnotations, 'node', children);
  for (const group of [vrm?.expressions?.preset, vrm?.expressions?.custom]) for (const expr of Object.values(group ?? {})) {
    if (expr.morphTargetBinds) expr.morphTargetBinds = duplicateReferences(expr.morphTargetBinds, 'node', children);
  }
  if (legacy?.firstPerson?.meshAnnotations) legacy.firstPerson.meshAnnotations = duplicateReferences(legacy.firstPerson.meshAnnotations, 'mesh', variants, true);
  for (const group of legacy?.blendShapeMaster?.blendShapeGroups ?? []) {
    if (group.binds) group.binds = duplicateReferences(group.binds, 'mesh', variants, true);
  }
}

/** Expand GPU batches into regular glTF nodes before editing or persisting the canonical source. */
export async function expandGpuInstances(record, loader) {
  const { json } = record, children = new Map(), custom = new Set();
  // Use the installed accessor reader for sparse, normalized, interleaved and meshopt streams.
  // No rendered objects or images are needed while reading the instance attribute data.
  loader.register(parser => ({ name: 'ReadInstanceAttributes', beforeRoot() {
    parser.json.scenes = [{ nodes: [] }]; parser.json.scene = 0;
    parser.json.animations = []; parser.json.cameras = [];
  } }));
  const { parser } = await loader.parseAsync(asArrayBuffer(record.bytes), '');
  const { writer, finish } = binaryWriter(record), colors = colorVariants(writer, parser);
  const originals = json.nodes.length;
  let total = 0;
  for (let nodeId = 0; nodeId < originals; nodeId++) {
    const node = json.nodes[nodeId], batch = node.extensions?.[EXTENSION];
    if (batch === undefined) continue;
    if (!batch || typeof batch !== 'object') throw new Error('Invalid GPU instancing declaration.');
    if (node.skin !== undefined) throw new Error('GPU-instanced skinning cannot be expanded independently. Export the rig as ordinary skinned nodes.');
    if (!json.meshes?.[node.mesh]) throw new Error('A GPU batch has no source mesh.');
    const companion = Object.keys(node.extensions).find(key => ![EXTENSION, 'KHR_lights_punctual', 'KHR_node_visibility', 'VRMC_node_constraint'].includes(key));
    if (companion || Object.keys(batch.extensions ?? {}).length) throw new Error(`GPU instances combined with "${companion || Object.keys(batch.extensions)[0]}" require their original shader or instance data.`);
    const attributes = [];
    for (const [name, index] of Object.entries(batch.attributes ?? {})) {
      checkAttribute(name, json.accessors?.[index]);
      attributes.push([name, await parser.getDependency('accessor', index)]);
    }
    const count = attributes[0]?.[1].count;
    if (!count || attributes.some(([, attr]) => attr.count !== count)) throw new Error('GPU instance attribute counts must agree.');
    const expanded = [];
    for (let i = 0; i < count; i++) {
      const child = { name: (node.name || json.meshes[node.mesh].name || 'Mesh') + ' ' + (i + 1), mesh: node.mesh };
      if (node.weights) child.weights = [...node.weights];
      const extra = {};
      for (const [name, attribute] of attributes) {
        const value = values(attribute, i);
        if (name === 'ROTATION') {
          const length = Math.hypot(...value);
          if (length < 1e-12) throw new Error('A GPU instance has an empty rotation quaternion.');
          child.rotation = value.map(x => x / length);
        } else if (TRANSFORMS.has(name)) child[TRANSFORMS.get(name)] = value;
        else {
          extra[name] = value.length === 1 ? value[0] : value;
          if (name !== '_COLOR_0' && name !== '_COLOR') custom.add(name);
        }
      }
      if (Object.keys(extra).length) child.extras = { instanceAttributes: extra };
      let tint = extra._COLOR_0;
      if (extra._COLOR !== undefined) {
        // _COLOR is application-defined and may also be an ID into a palette.
        if (tint === undefined && Array.isArray(extra._COLOR) && [3, 4].includes(extra._COLOR.length) &&
            extra._COLOR.every(x => x >= 0 && x <= 1)) tint = extra._COLOR;
        else custom.add('_COLOR');
      }
      child.mesh = await colors.mesh(node.mesh, tint);
      expanded.push(json.nodes.push(child) - 1);
    }
    node.children = [...(node.children ?? []), ...expanded];
    delete node.mesh; delete node.weights; delete node.extensions[EXTENSION];
    if (!Object.keys(node.extensions).length) delete node.extensions;
    children.set(nodeId, expanded);
    total += count;
  }
  remapBindings(json, children, colors.variants);
  for (const field of ['extensionsUsed', 'extensionsRequired']) {
    if (json[field]) json[field] = json[field].filter(name => name !== EXTENSION);
    if (!json[field]?.length) delete json[field];
  }
  const warnings = [`Expanded ${total} GPU mesh instances into editable nodes.`];
  if (custom.size) warnings.push(`Stored custom instance attributes ${[...custom].join(', ')} on the corresponding nodes.`);
  return { bytes: finish(), warnings };
}
