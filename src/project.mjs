import { PART_SLOTS, validatePartBytes } from './io/parts.mjs';
import { readFaceAsymmetry, readFaceFeatures } from './face/controls.mjs';
import { readFacePaint } from './face/paint-controls.mjs';
import { normalizeIdentityWeights } from './standard-identity.mjs';
import { BODY_DEFAULTS, FIT_POINTS } from './body/traits.mjs';

const FORMAT = 'AniCharacter';
const VERSION = 1;
const MAX_SEED = 0xffffffff;
export const MAX_PART_BYTES = 16 * 1024 * 1024;
export const MAX_MODEL_BYTES = 128 * 1024 * 1024;
export const MAX_CAST_BYTES = 256 * 1024 * 1024;
const MAX_PROJECT_PART_BYTES = 48 * 1024 * 1024;
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const ENUMS = {
  head: ['round', 'angular'],
  hair: ['sweep', 'bob', 'crop'],
  outfit: ['jacket', 'shirt'],
  fabric: ['solid', 'stripe', 'check'],
};
const UNIT_TRAITS = ['jaw', 'eyeSize', 'browTilt', 'pupilSize', 'fringe', 'shoulders'];
const COLORS = ['skinColor', 'eyeColor', 'hairColor', 'hairAccent', 'shirtColor', 'jacketColor'];
const OFFSETS = ['accessoryX', 'accessoryY', 'accessoryZ'];
const PART_FIELDS = {
  accessory: 'accessory', customHair: 'hair', customHead: 'head', customGarment: 'garment', characterModel: 'character',
};
const AXES = ['X', 'Y', 'Z', '-X', '-Y', '-Z'];
const BODY_KEYS = Object.keys(BODY_DEFAULTS);
const GROUPS = {
  face: ['head', 'jaw', 'eyeSize', 'browTilt', 'pupilSize'],
  hair: ['hair', 'fringe'],
  wardrobe: ['outfit', 'fabric'],
  body: BODY_KEYS,
  palette: COLORS,
};

const PALETTES = {
  Mulberry: ['#f6d5c7', '#5e8386', '#a26079', '#ecc0ab', '#f4e9df', '#48576b'],
  Ink: ['#e8b9a0', '#4d746e', '#1f2737', '#529a9b', '#d9e4e1', '#28394c'],
  Saffron: ['#a57258', '#b8864d', '#392623', '#cd8154', '#f3d8b1', '#7f4939'],
  Periwinkle: ['#f1d3cb', '#7772ac', '#766992', '#c2a5d9', '#e8edf7', '#434f83'],
  Cedar: ['#be8b72', '#567360', '#50352e', '#a46d52', '#d8e2c3', '#485744'],
  Apricot: ['#f0bc9d', '#897255', '#85453b', '#f2a868', '#f3e5d2', '#47566c'],
};
const PALETTE_VALUES = Object.values(PALETTES);

function paletteColors(palette) {
  return Object.fromEntries(COLORS.map((key, index) => [key, palette[index]]));
}

/** Return a fresh, complete set of editable avatar settings. */
export function defaultAppearance() {
  return {
    base: 'studio', head: 'round', hair: 'sweep', outfit: 'jacket', fabric: 'solid',
    jaw: .45, eyeSize: .55, browTilt: .5, pupilSize: .55, fringe: .55, ...BODY_DEFAULTS,
    ...paletteColors(PALETTES.Mulberry),
    accessory: null, customHair: null, customHead: null, customGarment: null,
    accessoryX: 0, accessoryY: 0, accessoryZ: 0, accessoryScale: 1,
    characterModel: null, fitUp: 'Y', fitFront: 'Z', fitLandmarks: {}, identityWeights: {}, faceFeatures: {}, faceAsymmetry: {}, facePaint: {}, standardHair: null,
  };
}

export function defaultLocks() {
  return { face: false, hair: false, wardrobe: false, body: false, palette: false };
}

export function emptyProject(parts = []) {
  return { format: FORMAT, version: VERSION, activeId: null, characters: [], parts };
}

/** Start a fresh cast with two independent, editable character recipes. */
export function makeProject(base = 'studio', palette = null) {
  const project = {
    ...emptyProject(), activeId: 'mira',
    characters: [
      { id: 'mira', name: 'Mira', appearance: defaultAppearance(), seed: 48631, locks: defaultLocks() },
      {
        id: 'ren', name: 'Ren', seed: 90218, locks: defaultLocks(),
        appearance: {
          ...defaultAppearance(),
          head: 'angular', hair: 'crop', outfit: 'shirt', fabric: 'stripe',
          jaw: .72, eyeSize: .42, browTilt: .63, pupilSize: .48, fringe: .32, shoulders: .67,
          ...paletteColors(PALETTES.Ink),
        },
      },
    ],
  };
  if (base === 'groza-v1') {
    Object.assign(project.characters[0].appearance, {
      base, skinColor: '#f4d2bf', eyeColor: '#c99658', hairColor: '#c19769',
      hairAccent: '#e8c18b', shirtColor: '#8b68a8', jacketColor: '#493650',
    });
    Object.assign(project.characters[1].appearance, {
      base, skinColor: '#e8bdad', eyeColor: '#438b94', hairColor: '#777f9c',
      hairAccent: '#c1cde4', shirtColor: '#536f86', jacketColor: '#364658',
    });
  } else if (base === 'open-v1' || base === 'amarillo-v1' || base === 'hiyori-v1') {
    Object.assign(project.characters[0].appearance, {base, head:'round', fringe:.5, jaw:0, eyeSize:0, browTilt:0, pupilSize:0}, palette);
    if(base==='hiyori-v1') Object.assign(project.characters[1].appearance, {base, head:'round', fringe:.5, jaw:0, eyeSize:0, browTilt:0, pupilSize:0, shoulders:.5, hair:'sweep', outfit:'jacket', fabric:'solid'}, palette);
    else Object.assign(project.characters[1].appearance, {base, hairColor:'#67485d',hairAccent:'#d297a4',eyeColor:'#7d596c'});
  }
  return project;
}

function numericSeed(seed) {
  if (!Number.isInteger(seed) || seed < 0 || seed > MAX_SEED) {
    throw new Error('Seed must be a whole number between 0 and 4294967295.');
  }
  return seed;
}

function seededRandom(seed) {
  let state = numericSeed(seed);
  // Mulberry32 is stable across JavaScript runtimes, including for seed zero.
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 0x100000000;
  };
}

/** Generate an appearance from a uint32 seed while retaining locked traits and the fitted accessory. */
export function generateAppearance(current = defaultAppearance(), seed, locks = {}) {
  const random = seededRandom(seed);
  const pick = values => values[Math.floor(random() * values.length)];
  const value = (low, high) => Math.round((low + random() * (high - low)) * 100) / 100;
  // Draw all groups before testing locks so changing a lock cannot perturb another group.
  const generated = {
    head: pick(ENUMS.head), jaw: value(.22, .86), eyeSize: value(.30, .84),
    browTilt: value(.18, .82), pupilSize: value(.32, .8),
    hair: pick(ENUMS.hair), fringe: value(.18, .9),
    outfit: pick(ENUMS.outfit), fabric: pick(ENUMS.fabric), shoulders: value(.22, .82),
    ...paletteColors(pick(PALETTE_VALUES)),
  };
  for (const key of BODY_KEYS) {
    if (key !== 'shoulders') generated[key] = value(.24, .76);
  }
  const appearance = { ...defaultAppearance(), ...current };
  if (current.base === 'hiyori-v1') {
    if (!locks.palette) appearance.hairColor = generated.hairColor;
    return appearance;
  }
  for (const [group, keys] of Object.entries(GROUPS)) {
    if ((locks[group] ?? (group === 'body' && locks.wardrobe)) === true) continue;
    if (current.base === 'imported' && group !== 'body') continue;
    for (const key of keys) appearance[key] = generated[key];
  }
  return appearance;
}

function record(value, label) {
  const prototype = value && typeof value === 'object' ? Object.getPrototypeOf(value) : undefined;
  if (prototype !== Object.prototype && prototype !== null) throw new Error(`${label} must be an object.`);
  return value;
}

function textField(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} is required.`);
  return value.trim();
}

function bounded(value, min, max, label) {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${label} must be a number between ${min} and ${max}.`);
  }
  return value;
}

export function fitCoordinates(key, xyz) {
  if (!Object.hasOwn(FIT_POINTS,key) || !Array.isArray(xyz) || xyz.length !== 3 ||
      !Array.from(xyz).every(value => Number.isFinite(value) && Number.isFinite(Math.fround(value)))) {
    throw new Error(`Enter three finite coordinates for the ${key} landmark.`);
  }
  return [...xyz];
}

function readAppearance(value, partSlots) {
  const source = record(value, 'Character appearance');
  const base = source.base === undefined ? 'studio' : source.base;
  if (!['studio','groza-v1','open-v1','amarillo-v1','hiyori-v1','imported'].includes(base)) throw new Error('Unknown character base.');
  const appearance = { base };
  for (const [key, choices] of Object.entries(ENUMS)) {
    if (!choices.includes(source[key])) throw new Error(`Unknown ${key} option.`);
    appearance[key] = source[key];
  }
  for (const key of UNIT_TRAITS) appearance[key] = bounded(source[key], 0, 1, key);
  for (const key of BODY_KEYS) {
    appearance[key] = source[key] === undefined ? BODY_DEFAULTS[key] : bounded(source[key], 0, 1, key);
  }
  for (const key of COLORS) {
    if (typeof source[key] !== 'string' || !/^#[0-9a-f]{6}$/i.test(source[key])) {
      throw new Error(`${key} must be a six-digit hex color.`);
    }
    appearance[key] = source[key].toLowerCase();
  }
  for (const [field, slot] of Object.entries(PART_FIELDS)) {
    const id = source[field] === undefined || source[field] === null ? null : textField(source[field], `${field} ID`);
    if (id !== null) {
      if (!partSlots.has(id)) throw new Error(`The ${field} "${id}" is missing from the project.`);
      if (partSlots.get(id) !== slot) throw new Error(`The ${field} "${id}" must belong to the ${slot} slot.`);
    }
    appearance[field] = id;
  }
  if (base === 'imported' && !appearance.characterModel) throw new Error('An imported character needs its source model.');
  for (const [key, fallback] of [['fitUp', 'Y'], ['fitFront', 'Z']]) {
    appearance[key] = source[key] === undefined ? fallback : source[key];
    if (!AXES.includes(appearance[key])) throw new Error('Choose a valid fitting axis.');
  }
  if (appearance.fitUp.at(-1) === appearance.fitFront.at(-1)) throw new Error('The up and front axes must be perpendicular.');
  appearance.identityWeights = normalizeIdentityWeights(source.identityWeights ?? {});
  appearance.faceFeatures = readFaceFeatures(source.faceFeatures);
  appearance.faceAsymmetry = readFaceAsymmetry(source.faceAsymmetry, appearance.faceFeatures);
  appearance.facePaint = readFacePaint(source.facePaint);
  if (source.standardHair !== undefined && source.standardHair !== null && (typeof source.standardHair !== 'string' || source.standardHair.length > 100)) throw new Error('Invalid hairstyle name.');
  appearance.standardHair = source.standardHair ?? null;
  appearance.fitLandmarks = {};
  for (const [key, xyz] of Object.entries(record(source.fitLandmarks === undefined ? {} : source.fitLandmarks, 'Fit landmarks'))) {
    appearance.fitLandmarks[key] = fitCoordinates(key,xyz);
  }
  for (const key of OFFSETS) appearance[key] = bounded(source[key], -1, 1, key);
  appearance.accessoryScale = bounded(source.accessoryScale, .05, 6, 'accessoryScale');
  return appearance;
}

function readLocks(value) {
  const source = record(value, 'Character locks');
  const locks = {};
  for (const group of Object.keys(GROUPS)) {
    if (group === 'body' && source.body === undefined) { locks.body = source.wardrobe; continue; }
    if (typeof source[group] !== 'boolean') throw new Error(`The ${group} lock must be true or false.`);
    locks[group] = source[group];
  }
  return locks;
}

/** Decode one raw, padded GLB base64 payload within the project part limit. */
export function decodePartData(source, limit = MAX_PART_BYTES) {
  if (typeof source !== 'string' || source.length > Math.ceil(limit / 3) * 4) {
    throw new Error(`A project asset must be raw GLB base64 and fit within ${limit / 1048576} MiB.`);
  }
  if (source.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(source)) {
    throw new Error('A project part contains invalid GLB base64.');
  }
  const padding = source.endsWith('==') ? 2 : source.endsWith('=') ? 1 : 0;
  if (padding && (BASE64_ALPHABET.indexOf(source[source.length - padding - 1]) & (padding === 2 ? 15 : 3))) {
    throw new Error('A project part contains invalid GLB base64 padding.');
  }
  if (source.length / 4 * 3 - padding > limit) throw new Error(`A project asset exceeds the ${limit / 1048576} MiB GLB limit.`);
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(source);
  const binary = atob(source);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function uniqueId(ids, id, label) {
  if (ids.has(id)) throw new Error(`Duplicate ${label} ID "${id}".`);
  ids.add(id);
  return id;
}

/** Parse versioned project data into fresh plain objects with validated references. */
export function parseProject(value, { allowEmpty = false } = {}) {
  let source = value;
  if (typeof value === 'string') {
    try {
      source = JSON.parse(value);
    } catch {
      throw new Error('The project is not valid JSON.');
    }
  }
  record(source, 'Project');
  if (source.format !== FORMAT) throw new Error('This is not an AniCharacter project.');
  if (source.version !== VERSION) throw new Error(`Unsupported AniCharacter project version "${source.version}".`);
  if (!Array.isArray(source.parts)) throw new Error('Project parts must be an array.');
  if (!Array.isArray(source.characters) || (!allowEmpty && !source.characters.length)) {
    throw new Error('An AniCharacter project requires at least one character.');
  }

  const partSlots = new Map();
  let totalBytes = 0, partBytes = 0;
  const parts = source.parts.map(item => {
    const part = record(item, 'Project part');
    const id = textField(part.id, 'Part ID');
    if (partSlots.has(id)) throw new Error(`Duplicate part ID "${id}".`);
    const name = textField(part.name, 'Part name');
    const slot = part.slot === undefined ? 'accessory' : part.slot;
    if (!PART_SLOTS.includes(slot)) throw new Error(`Part "${name}" has an unknown slot.`);
    partSlots.set(id, slot);
    try {
      const bytes = decodePartData(part.data, slot === 'character' ? MAX_MODEL_BYTES : MAX_PART_BYTES);
      totalBytes += bytes.byteLength;
      if (slot !== 'character') partBytes += bytes.byteLength;
      if (partBytes > MAX_PROJECT_PART_BYTES) throw new Error('Project parts exceed the 48 MiB total GLB limit.');
      if (totalBytes > MAX_CAST_BYTES) throw new Error('Project assets exceed the 256 MiB total limit.');
      validatePartBytes(bytes, slot);
    } catch (error) {
      throw new Error(`Part "${name}" could not be opened. ${error.message}`, { cause: error });
    }
    if (slot === 'character') {
      const sourceFormat = part.sourceFormat ?? 'glb';
      if (!['glb','vrm','fbx','obj','pmx','pmd'].includes(sourceFormat)) throw new Error('Unknown model file format.');
      return { id, name, data: part.data, slot, sourceFormat };
    }
    return { id, name, data: part.data, slot };
  });

  const characterIds = new Set();
  const characters = source.characters.map(item => {
    const character = record(item, 'Character');
    return {
      id: uniqueId(characterIds, textField(character.id, 'Character ID'), 'character'),
      name: textField(character.name, 'Character name'),
      appearance: readAppearance(character.appearance, partSlots),
      seed: numericSeed(character.seed),
      locks: readLocks(character.locks),
    };
  });
  const empty = allowEmpty && !characters.length && source.activeId === null;
  const activeId = empty ? null : textField(source.activeId, 'Active character ID');
  if (!empty && !characterIds.has(activeId)) throw new Error(`The active character "${activeId}" is missing from the project.`);
  return { format: FORMAT, version: VERSION, activeId, characters, parts };
}

/** Duplicate one cast entry, retain all project parts, and select the new entry. */
export function duplicateCharacter(project, id) {
  const characters = project.characters.map(character => ({
    ...character, appearance: { ...character.appearance }, locks: { ...character.locks },
  }));
  const copy = characters.find(character => character.id === id);
  if (!copy) throw new Error(`The character "${id}" is missing from the project.`);
  const ids = new Set(characters.map(character => character.id));
  const names = new Set(characters.map(character => character.name));
  let ordinal = 1;
  let name = `${copy.name} Copy`;
  while (names.has(name)) name = `${copy.name} Copy ${++ordinal}`;
  let activeId = `character-${ordinal}`;
  while (ids.has(activeId)) activeId = `character-${++ordinal}`;
  characters.push({ ...copy, id: activeId, name, appearance: structuredClone(copy.appearance), locks: { ...copy.locks } });
  const parts = project.parts.map(part => ({ ...part }));
  return { ...project, activeId, characters, parts };
}

