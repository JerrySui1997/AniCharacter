import { PART_SLOTS } from './io/parts.mjs';
import { decodePartData, MAX_MODEL_BYTES, parseProject } from './project.mjs';

const FORMAT = 'AniCharacterRecipe';
const VERSION = 1;
const MOUNTS = {
  accessory: 'accessory', customHair: 'hair', customHead: 'head', customGarment: 'garment', characterModel: 'character',
};

function object(value, label) {
  const prototype = value && typeof value === 'object' ? Object.getPrototypeOf(value) : undefined;
  if (prototype !== Object.prototype && prototype !== null) throw new Error(`${label} must be an object.`);
  return value;
}

function string(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} is required.`);
  return value.trim();
}

export async function recipePartDigest(part) {
  return digestBytes(decodePartData(part.data, part.slot === 'character' ? MAX_MODEL_BYTES : undefined));
}

export async function digestBytes(bytes) {
  const hash = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

function readRecipe(raw) {
  let recipe = raw;
  if (typeof raw === 'string') {
    try {
      recipe = JSON.parse(raw);
    } catch {
      throw new Error('The recipe is not valid JSON.');
    }
  }
  object(recipe, 'Character recipe');
  if (recipe.format !== FORMAT) throw new Error('This is not an AniCharacter recipe.');
  if (recipe.version !== VERSION) throw new Error(`Unsupported AniCharacter recipe version "${recipe.version}".`);
  if (!Array.isArray(recipe.parts)) throw new Error('Recipe parts must be an array.');
  const parts = new Map();
  for (const entry of recipe.parts) {
    const part = object(entry, 'Recipe part');
    const id = string(part.id, 'Recipe part ID');
    const name = string(part.name, 'Recipe part name');
    if (parts.has(id)) throw new Error(`Duplicate recipe part ID "${id}".`);
    if (!PART_SLOTS.includes(part.slot)) throw new Error(`Recipe part "${name}" has an unknown slot.`);
    if (typeof part.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(part.sha256)) {
      throw new Error(`Recipe part "${name}" needs a valid SHA-256 hash.`);
    }
    parts.set(id, { name, slot: part.slot, sha256: part.sha256.toLowerCase() });
  }
  return {
    name: string(recipe.name, 'Recipe character name'),
    appearance: object(recipe.appearance, 'Recipe appearance'),
    seed: recipe.seed,
    locks: object(recipe.locks, 'Recipe locks'),
    parts,
  };
}

/** Export one project character as settings and exact part references without model data. */
export async function exportRecipe(project, character) {
  const current = parseProject(project);
  const id = typeof character === 'string' ? character : character?.id;
  const selected = current.characters.find(entry => entry.id === id);
  if (!selected) throw new Error('Choose a character from this project to export a recipe.');
  const { name, appearance, seed, locks } = selected;
  const partIds = new Set(Object.keys(MOUNTS).map(field => appearance[field]).filter(Boolean));
  const parts = [];
  for (const part of current.parts) {
    if (!partIds.has(part.id)) continue;
    parts.push({ id: part.id, name: part.name, slot: part.slot, sha256: await recipePartDigest(part) });
  }
  return { format: FORMAT, version: VERSION, name, appearance, seed, locks, parts };
}

function uniqueCharacter(current, name) {
  const ids = new Set(current.characters.map(entry => entry.id));
  const names = new Set(current.characters.map(entry => entry.name));
  let ordinal = 1;
  while (ids.has(`character-${ordinal}`)) ordinal++;
  let suffix = 2;
  let displayName = name;
  while (names.has(displayName)) displayName = `${name} ${suffix++}`;
  return { id: `character-${ordinal}`, name: displayName };
}

/** Append and select a fresh character after resolving its custom parts in the current library. */
export async function addRecipe(project, raw, resolveMissing = async () => null) {
  const recipe = readRecipe(raw);
  const current = parseProject(project, { allowEmpty: true });
  const appearance = { ...recipe.appearance };
  const relevant = [];
  for (const [field, slot] of Object.entries(MOUNTS)) {
    if (appearance[field] === undefined || appearance[field] === null) continue;
    const id = string(appearance[field], `Recipe ${slot} reference`);
    const expected = recipe.parts.get(id);
    if (expected?.slot !== slot) throw new Error(`Recipe ${slot} reference "${id}" needs a matching part description.`);
    let match;
    for (const candidate of current.parts) {
      if (candidate.slot === slot && await recipePartDigest(candidate) === expected.sha256) {
        match = candidate;
        break;
      }
    }
    if (!match) match = await resolveMissing(expected, current.parts);
    if (!match) {
      if (slot === 'character') throw new Error(`Import the original "${expected.name}" character into this cast, then open its recipe again.`);
      throw new Error(`Import the original "${expected.name}" GLB into the ${slot} library, then open this recipe again.`);
    }
    appearance[field] = match.id;
    relevant.push(match);
  }
  const identity = uniqueCharacter(current, recipe.name);
  const { characters: [added], parts } = parseProject({
    format: current.format, version: current.version, activeId: identity.id, parts: relevant,
    characters: [{ ...identity, appearance, seed: recipe.seed, locks: recipe.locks }],
  });
  const extraParts = parts.filter(part => !current.parts.some(entry => entry.id === part.id));
  const next = { ...current, activeId: added.id, characters: [...current.characters, added] };
  return extraParts.length ? parseProject({ ...next, parts: [...current.parts, ...extraParts] }) : next;
}
