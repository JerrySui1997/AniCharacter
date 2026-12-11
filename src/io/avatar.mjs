import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { isImportedPartMaterial } from './parts.mjs';
import { grozaInCredits, isGroza, writeAssetCredits } from './credits.mjs';

const PRESET_EXPRESSIONS = ['blink', 'happy', 'aa', 'ih', 'ou', 'ee', 'oh', 'blinkLeft', 'blinkRight', 'angry', 'sad', 'surprised', 'relaxed', 'lookUp', 'lookDown', 'lookLeft', 'lookRight'];
const CUSTOM_EXPRESSIONS = ['joy', 'mouthClosed', 'Sil'];
const HAIR_CHAINS = ['hairLeft', 'hairRight'];
const VRM_LICENSE = 'https://vrm.dev/licenses/1.0/';

// Parent chains are nearest-first. Optional intermediary bones may be absent.
const HUMANOID = [
  ['hips', true, []],
  ['spine', true, ['hips']],
  ['chest', false, ['spine']],
  ['upperChest', false, ['chest']],
  ['neck', false, ['upperChest', 'chest', 'spine']],
  ['head', true, ['neck', 'upperChest', 'chest', 'spine']],
  ['jaw', false, ['head']],
];

for (const side of ['left', 'right']) {
  HUMANOID.push(
    [side + 'Eye', false, ['head']],
    [side + 'UpperLeg', true, ['hips']],
    [side + 'LowerLeg', true, [side + 'UpperLeg']],
    [side + 'Foot', true, [side + 'LowerLeg']],
    [side + 'Toes', false, [side + 'Foot']],
    [side + 'Shoulder', false, ['upperChest', 'chest', 'spine']],
    [side + 'UpperArm', true, [side + 'Shoulder', 'upperChest', 'chest', 'spine']],
    [side + 'LowerArm', true, [side + 'UpperArm']],
    [side + 'Hand', true, [side + 'LowerArm']],
  );
  for (const finger of ['Thumb', 'Index', 'Middle', 'Ring', 'Little']) {
    const segments = finger === 'Thumb'
      ? ['Metacarpal', 'Proximal', 'Distal']
      : ['Proximal', 'Intermediate', 'Distal'];
    let parent = side + 'Hand';
    for (const segment of segments) {
      const name = side + finger + segment;
      HUMANOID.push([name, false, [parent]]);
      parent = name;
    }
  }
}

const trackedBones = new Set([
  ...HUMANOID.map(([name]) => name),
  ...HAIR_CHAINS.flatMap(name => [name, name + 'Tip']),
]);

function mapVisibleBones(root) {
  const bones = new Map();
  root.traverseVisible(object => {
    if (!object.isBone || !trackedBones.has(object.name)) return;
    if (bones.has(object.name)) throw new Error(`Avatar has two bones named "${object.name}".`);
    bones.set(object.name, object);
  });
  return bones;
}

function ancestorOf(ancestor, descendant) {
  for (let parent = descendant.parent; parent; parent = parent.parent) {
    if (parent === ancestor) return true;
  }
  return false;
}

function validateHumanoid(bones) {
  const mappedNodes = new Set(HUMANOID.map(([name]) => bones.get(name)).filter(Boolean));
  for (const [name, required, parents] of HUMANOID) {
    const bone = bones.get(name);
    if (!bone && required) throw new Error(`VRM export requires the "${name}" bone.`);
    if (!bone) continue;
    const expectedParent = parents.find(candidate => bones.has(candidate));
    let humanoidParent = bone.parent;
    while (humanoidParent && !mappedNodes.has(humanoidParent)) humanoidParent = humanoidParent.parent;
    if (parents.length && (!expectedParent || humanoidParent !== bones.get(expectedParent))) {
      throw new Error(`The "${name}" bone must have "${expectedParent ?? parents[0]}" as its nearest humanoid parent.`);
    }
    if (![bone.scale.x, bone.scale.y, bone.scale.z].every(scale => Number.isFinite(scale) && scale > 0)) {
      throw new Error(`The "${name}" bone must have a positive scale for VRM export.`);
    }
  }
}

function writeVrm(writer, bones, meta) {
  const { json, nodeMap, extensionsUsed } = writer;
  const humanBones = {};
  for (const [name] of HUMANOID) {
    if (bones.has(name)) humanBones[name] = { node: nodeMap.get(bones.get(name)) };
  }

  const preset = {}, custom = {};
  for (const [mesh, node] of nodeMap) {
    const nodeMesh = json.nodes[node].mesh;
    if (nodeMesh === undefined || !mesh.morphTargetDictionary) continue;
    const primitives = json.meshes[nodeMesh].primitives;
    for (const [names, group] of [[PRESET_EXPRESSIONS, preset], [CUSTOM_EXPRESSIONS, custom]]) {
      for (const name of names) {
        // Eden's four authored gaze shapes use an uppercase initial.
        const original = name.startsWith('look') ? `L${name.slice(1)}` : name;
        const index = mesh.morphTargetDictionary[name] ?? mesh.morphTargetDictionary[original];
        if (!Number.isInteger(index) || index < 0 || !primitives.every(primitive => primitive.targets?.[index])) continue;
        group[name] ??= { morphTargetBinds: [] };
        group[name].morphTargetBinds.push({ node, index, weight: 1 });
      }
    }
  }
  const extension = { specVersion: '1.0', meta, humanoid: { humanBones } };
  if (Object.keys(preset).length) extension.expressions = { preset };
  if (Object.keys(custom).length) (extension.expressions ??= {}).custom = custom;
  json.extensions ??= {};
  json.extensions.VRMC_vrm = extension;
  extensionsUsed.VRMC_vrm = true;

  const springs = [];
  for (const name of HAIR_CHAINS) {
    const start = bones.get(name);
    const tip = bones.get(name + 'Tip');
    if (!start || !tip) continue;
    if (!ancestorOf(start, tip)) throw new Error(`The "${tip.name}" bone must descend from "${name}".`);
    springs.push({
      name,
      joints: [
        { node: nodeMap.get(start), hitRadius: .015, stiffness: 1.15, gravityPower: .18, gravityDir: [0, -1, 0], dragForce: .46 },
        { node: nodeMap.get(tip) },
      ],
    });
  }
  if (springs.length) {
    json.extensions.VRMC_springBone = { specVersion: '1.0', springs };
    extensionsUsed.VRMC_springBone = true;
  }
}

function writeMToonFallback(material, definition, writer) {
  // MToon ignores vertex colors and PBR maps. Keep those materials and advanced glTF shaders as authored.
  if (material.type !== 'MeshStandardMaterial' || isImportedPartMaterial(material) || material.vertexColors ||
      material.map || material.metalnessMap || material.roughnessMap ||
      material.normalMap || material.aoMap || material.emissiveMap || material.metalness > .25) return;
  const color = definition.pbrMetallicRoughness.baseColorFactor ?? [1, 1, 1, 1];
  definition.extensions ??= {};
  definition.extensions.VRMC_materials_mtoon = {
    specVersion: '1.0',
    shadeColorFactor: color.slice(0, 3).map(channel => Math.max(0, Math.min(1, channel * .66))),
    shadingShiftFactor: -.05,
    shadingToonyFactor: .78,
  };
  writer.extensionsUsed.VRMC_materials_mtoon = true;
}

function hasIdentityTransform(node) {
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
  return !node.matrix && (node.translation ?? [0, 0, 0]).every(value => value === 0) &&
    x === 0 && y === 0 && z === 0 && Math.abs(w) === 1 &&
    (node.scale ?? [1, 1, 1]).every(value => value === 1);
}

function promoteNeutralSkinNodes(writer) {
  const { json, nodeMap } = writer;
  const groups = new Set();
  for (const [object, index] of nodeMap) {
    if (object.isGroup && hasIdentityTransform(json.nodes[index])) groups.add(index);
  }
  for (const scene of json.scenes) {
    const roots = [];
    function visit(index) {
      const node = json.nodes[index];
      if (!groups.has(index) || !node.children?.length) return;
      // Move only identity leaf meshes. Their indices, skin joints and expression references stay intact.
      node.children = node.children.filter(child => {
        const leaf = json.nodes[child];
        if (leaf.skin !== undefined && leaf.mesh !== undefined && !leaf.children?.length && hasIdentityTransform(leaf)) {
          roots.push(child);
          return false;
        }
        visit(child);
        return true;
      });
      if (!node.children.length) delete node.children;
    }
    for (const index of scene.nodes ?? []) visit(index);
    if (roots.length) scene.nodes.push(...roots);
  }
}

/** Export a neutral, meter-scale avatar as binary glTF or VRM 1.0. */
export async function exportAvatar(root, { name, format = 'vrm', authors = ['Avatar Creator'], source = null, credits = [], partSlot = null, partRestJoints = null, allowDistribution = false } = {}) {
  if (format !== 'vrm' && format !== 'glb') throw new Error('Choose VRM or GLB as the avatar export format.');
  if (!root?.isObject3D) throw new Error('Build an avatar before exporting.');
  const title = typeof name === 'string' && name.trim() ? name.trim() : 'Untitled Avatar';
  const meta = {
    name: title,
    authors: Array.isArray(authors) ? authors.filter(author => typeof author === 'string' && author.trim()).map(author => author.trim()) : [],
    licenseUrl: VRM_LICENSE,
  };
  if (!meta.authors.length) meta.authors = ['Avatar Creator'];
  const restricted = isGroza(source) ? source : grozaInCredits(credits);
  const originators = [source, ...credits.map(credit => credit.source)].filter(Boolean);
  meta.authors = [...new Set([...originators.flatMap(entry => [entry.author, entry.rigging]), ...meta.authors].filter(Boolean))];
  const notices = [...new Set([source?.terms, ...credits.flatMap(credit => [credit.copyright, credit.source?.terms])].filter(Boolean))];
  if (notices.length) meta.copyrightInformation = notices.join('\n');
  if (restricted) {
    meta.commercialUsage = 'personalNonProfit';
    meta.allowRedistribution = false;
  } else if (allowDistribution) {
    meta.avatarPermission = 'everyone';
    meta.commercialUsage = 'corporation';
    meta.allowRedistribution = true;
    meta.modification = 'allowModificationRedistribution';
  }
  const bones = format === 'vrm' ? mapVisibleBones(root) : null;
  if (bones) validateHumanoid(bones);

  const exporter = new GLTFExporter();
  exporter.register(writer => ({
    writeMaterialAsync(material, definition) {
      if (bones) writeMToonFallback(material, definition, writer);
    },
    afterParse() {
      const { json, nodeMap } = writer;
      if (!json.skins?.length) throw new Error('The avatar has no visible skinned mesh to export.');
      if (json.skins.some(skin => skin.joints.some(joint => !Number.isInteger(joint)))) {
        throw new Error('A visible mesh is bound to a joint outside the visible avatar tree.');
      }
      json.scenes[json.scene ?? 0].name = title;
      writeAssetCredits(json.asset, { source, credits });
      if (partSlot === 'garment') {
        const part = { slot: partSlot, coverage: 'outfit' };
        if (partRestJoints) {
          const joints = [];
          for (const [bone,rest] of partRestJoints) if (nodeMap.has(bone)) joints.push([nodeMap.get(bone),...rest.toArray()]);
          part.fit = { version:1, joints };
        }
        json.asset.extras = { ...json.asset.extras, anicharacterPart:part };
      }
      promoteNeutralSkinNodes(writer);
      if (bones) writeVrm(writer, bones, meta);
    },
  }));
  return exporter.parseAsync(root, { binary: true, onlyVisible: true, trs: true });
}
