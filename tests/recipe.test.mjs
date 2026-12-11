import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { makeProject } from '../src/project.mjs';
import { addRecipe, exportRecipe } from '../src/recipe.mjs';

const original = await readFile(new URL('../assets/aster-pin.glb', import.meta.url));
const altered = Buffer.from(original);
const marker = Buffer.from('enamel1');
const markerOffset = altered.indexOf(marker);
assert.ok(markerOffset > 20);
altered[markerOffset + marker.length - 1] = '0'.charCodeAt(0);

function sourceWithPin() {
  const source = makeProject('groza-v1');
  const character = source.characters[0];
  character.appearance.accessory = 'source-pin';
  character.appearance.accessoryX = .025;
  character.locks.face = true;
  character.seed = 38542;
  source.parts.push(
    { id: 'source-pin', name: 'Star pin', slot: 'accessory', data: original.toString('base64') },
    { id: 'unreferenced', name: 'Spare', slot: 'accessory', data: altered.toString('base64') },
  );
  return { source, character };
}

test('a Groza recipe without custom parts carries its base and settings without source assets', async () => {
  const source = makeProject('groza-v1');
  const recipe = await exportRecipe(source, source.characters[0]);
  assert.equal(recipe.format, 'AniCharacterRecipe');
  assert.equal(recipe.version, 1);
  assert.equal(recipe.appearance.base, 'groza-v1');
  assert.deepEqual(recipe.parts, []);
  assert.ok(Buffer.byteLength(JSON.stringify(recipe)) < 1500);

  const target = makeProject();
  const imported = await addRecipe(target, JSON.stringify(recipe));
  const added = imported.characters.at(-1);
  assert.notEqual(added.name, target.characters[0].name);
  assert.equal(imported.activeId, added.id);
  assert.deepEqual(added.appearance, source.characters[0].appearance);
  assert.deepEqual(added.locks, source.characters[0].locks);
  assert.equal(added.seed, source.characters[0].seed);
  assert.deepEqual(imported.parts, []);
  added.appearance.jaw = .03;
  assert.notEqual(source.characters[0].appearance.jaw, .03);
});

test('recipe identifies only mounted parts and resolves exact bytes and slot across filenames', async () => {
  const { source, character } = sourceWithPin();
  const recipe = await exportRecipe(source, character.id);
  assert.deepEqual(recipe.parts, [{
    id: 'source-pin', name: 'Star pin', slot: 'accessory',
    sha256: createHash('sha256').update(original).digest('hex'),
  }]);
  assert.ok(Buffer.byteLength(JSON.stringify(recipe)) < 1700);

  const target = makeProject();
  target.parts.push(
    { id: 'source-pin', name: 'Star pin', slot: 'accessory', data: altered.toString('base64') },
    { id: 'other-slot', name: 'Star pin', slot: 'hair', data: original.toString('base64') },
    { id: 'local-match', name: 'Renamed locally', slot: 'accessory', data: original.toString('base64') },
  );
  const imported = await addRecipe(target, recipe);
  const characterCopy = imported.characters.at(-1);
  assert.equal(characterCopy.appearance.accessory, 'local-match');
  assert.equal(characterCopy.appearance.accessoryX, .025);
  assert.deepEqual(imported.parts, target.parts);
  assert.notStrictEqual(imported.parts, target.parts);
  assert.equal(characterCopy.seed, 38542);
  assert.equal(characterCopy.locks.face, true);
});

test('a missing matching part reports its name and slot without editing the project', async () => {
  const { source, character } = sourceWithPin();
  const recipe = await exportRecipe(source, character);
  const target = makeProject();
  target.parts.push(
    { id: 'source-pin', name: 'Star pin', slot: 'accessory', data: altered.toString('base64') },
    { id: 'same-bytes', name: 'Star pin', slot: 'hair', data: original.toString('base64') },
  );
  const before = JSON.stringify(target);
  await assert.rejects(addRecipe(target, recipe), /Star pin.*accessory/i);
  assert.equal(JSON.stringify(target), before);
});

test('recipe validation rejects bad settings and hash entries, and ignores unrelated JSON data', async () => {
  const { source, character } = sourceWithPin();
  const recipe = await exportRecipe(source, character);
  const contaminated = {
    ...recipe, asset: 'forbidden arbitrary content', source: { body: 'irrelevant raw data' },
    appearance: { ...recipe.appearance, payload: 'stray geometry' },
    parts: recipe.parts.map(part => ({ ...part, data: 'not transferred or stored' })),
  };
  const clean = await addRecipe(source, contaminated);
  const newCharacter = clean.characters.at(-1);
  assert.equal(newCharacter.appearance.payload, undefined);
  assert.equal(newCharacter.asset, undefined);
  assert.equal(clean.parts[0].data, source.parts[0].data);
  await assert.rejects(addRecipe(source, { ...recipe, appearance: { ...recipe.appearance, eyeSize: 4 } }), /eyeSize/);
  await assert.rejects(addRecipe(source, { ...recipe, parts: [{ ...recipe.parts[0], sha256: 'abc' }] }), /SHA-256/i);
});
