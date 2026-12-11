import assert from 'node:assert/strict';
import test from 'node:test';
import { decodePartData, defaultAppearance, duplicateCharacter, generateAppearance, makeProject, parseProject } from '../src/project.mjs';

function samplePart(uri, nodes = [0]) {
  const manifest = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: 36, ...(uri && { uri }) }],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes }],
    scene: 0,
  };
  const json = new TextEncoder().encode(JSON.stringify(manifest));
  const len = Math.ceil(json.byteLength / 4) * 4;
  const bytes = new Uint8Array(20 + len + 8 + 36);
  const view = new DataView(bytes.buffer);
  [0x46546c67, 2, bytes.byteLength, len, 0x4e4f534a].forEach((value, i) => view.setUint32(i * 4, value, true));
  bytes.fill(0x20, 20, 20 + len);
  bytes.set(json, 20);
  view.setUint32(20 + len, 36, true);
  view.setUint32(24 + len, 0x004e4942, true);
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((value, i) => view.setFloat32(28 + len + i * 4, value, true));
  return Buffer.from(bytes).toString('base64');
}

test('a new project opens on one of two independently editable characters', () => {
  const project = makeProject();
  assert.equal(project.characters.length, 2);
  assert.ok(project.characters.some(character => character.id === project.activeId));
  const [first, second] = project.characters;
  assert.notEqual(first.name, second.name);
  assert.notEqual(first.appearance.hair, second.appearance.hair);
  const opened = parseProject(JSON.stringify(project));
  assert.deepEqual(opened, project);
  opened.characters[0].appearance.jaw = .13;
  opened.characters[0].locks.hair = true;
  assert.notEqual(opened.characters[1].appearance.jaw, .13);
  assert.equal(opened.characters[1].locks.hair, false);
  assert.deepEqual(project, makeProject());
});

test('seeded generation is reproducible and preserves locks without changing other draws', () => {
  const current = { ...defaultAppearance(), accessory: 'scarf', accessoryX: -.6, accessoryScale: 2.5 };
  const first = generateAppearance(current, 1234);
  assert.deepEqual(generateAppearance(current, 1234), first);
  assert.notDeepEqual(generateAppearance(current, 1235), first);
  const locked = generateAppearance(current, 1234, { face: true, palette: true });
  for (const key of ['head', 'jaw', 'eyeSize', 'browTilt', 'pupilSize', 'skinColor', 'eyeColor', 'hairColor', 'hairAccent', 'shirtColor', 'jacketColor']) {
    assert.equal(locked[key], current[key], key);
  }
  for (const key of ['hair', 'fringe', 'outfit', 'fabric', 'shoulders']) {
    assert.equal(locked[key], first[key], key);
  }
  assert.equal(locked.accessory, 'scarf');
  assert.equal(locked.accessoryX, -.6);
  assert.equal(locked.accessoryScale, 2.5);
});

test('duplicating creates and selects an independent character with a unique id', () => {
  const original = makeProject();
  const source = original.characters[0];
  const changed = duplicateCharacter(original, source.id);
  assert.equal(original.characters.length, 2);
  assert.equal(changed.characters.length, 3);
  const added = changed.characters.find(character => character.id === changed.activeId);
  assert.ok(added);
  assert.ok(original.characters.every(character => character.id !== added.id));
  assert.deepEqual(added.appearance, source.appearance);
  added.appearance.fringe = .05;
  added.locks.hair = true;
  assert.notEqual(changed.characters[0].appearance.fringe, .05);
  assert.equal(source.locks.hair, false);
  assert.throws(() => duplicateCharacter(original, 'absent'), /character/i);
});

test('the project parser rejects malformed metadata and dangling references', () => {
  const scenarios = [
    [project => { project.version = 8; }, /version/i],
    [project => { project.characters[1].id = project.characters[0].id; }, /duplicate/i],
    [project => { project.activeId = 'absent'; }, /active/i],
    [project => { project.characters[0].appearance.head = 'octagonal'; }, /head/i],
    [project => { project.characters[0].appearance.eyeColor = '#ffffff\n'; }, /eyeColor/i],
    [project => { project.characters[0].appearance.pupilSize = Infinity; }, /pupilSize/i],
    [project => { project.characters[0].appearance.accessoryScale = 0; }, /accessoryScale/i],
    [project => { project.characters[0].appearance.accessory = 'absent'; }, /accessory/i],
  ];
  for (const [change, expected] of scenarios) {
    const project = makeProject();
    change(project);
    assert.throws(() => parseProject(project), expected);
  }
});

test('project parts round-trip their raw base64 and must contain a self-contained GLB', () => {
  const project = makeProject();
  project.parts.push({ id: 'scarf', name: 'Scarf', slot: 'accessory', data: samplePart() });
  project.characters[0].appearance.accessory = 'scarf';
  const opened = parseProject(JSON.stringify(project));
  assert.deepEqual(opened, project);
  assert.throws(() => decodePartData('YWI\n'), /base64/i);
  for (const data of ['%%%%', 'QUJDRA==', samplePart('mesh.bin'), samplePart(undefined, []), 'A'.repeat(24 * 1024 * 1024)]) {
    const invalid = { ...project, parts: [{ ...project.parts[0], data }] };
    assert.throws(() => parseProject(invalid), /part|GLB|base64|embed/i);
  }
});

test('legacy accessories get a slot and custom swaps preserve their slot through generation', () => {
  const project = makeProject();
  project.parts.push(
    { id: 'pin', name: 'Pin', data: samplePart() },
    { id: 'bob', name: 'Bob', slot: 'hair', data: samplePart() },
    { id: 'face', name: 'Face', slot: 'head', data: samplePart() },
  );
  Object.assign(project.characters[0].appearance, { accessory: 'pin', customHair: 'bob', customHead: 'face' });
  const normalized = parseProject(project);
  assert.equal(normalized.parts[0].slot, 'accessory');
  const after = generateAppearance(normalized.characters[0].appearance, 0);
  assert.equal(after.accessory, 'pin');
  assert.equal(after.customHair, 'bob');
  assert.equal(after.customHead, 'face');
  assert.equal(after.customGarment, null);
  project.characters[0].appearance.customHead = 'bob';
  assert.throws(() => parseProject(project), /head.*slot/i);
});

test('a whole imported character keeps its source, independent body fit and recipe through interchange', async () => {
  const { exportRecipe, addRecipe } = await import('../src/recipe.mjs');
  const cast = makeProject();
  cast.parts.push({ id: 'artist-model', name: 'Artist model', slot: 'character', sourceFormat: 'fbx', data: samplePart() });
  Object.assign(cast.characters[0].appearance, {
    base: 'imported', characterModel: 'artist-model', waistWidth: .23, height: .81,
    fitUp: 'Z', fitFront: '-Y', fitLandmarks: { head: [.02, 1.49, -.04] },
  });
  const reopened = parseProject(JSON.stringify(cast));
  assert.deepEqual(reopened, cast);
  const copy = duplicateCharacter(reopened, reopened.activeId).characters.at(-1);
  copy.appearance.fitLandmarks.head[0] = .4;
  assert.equal(reopened.characters[0].appearance.fitLandmarks.head[0], .02);
  const locked = generateAppearance(copy.appearance, 0, { body: true });
  assert.equal(locked.height, .81);
  assert.equal(locked.waistWidth, .23);
  assert.equal(locked.characterModel, 'artist-model');
  const recipe = await exportRecipe(reopened, reopened.activeId);
  assert.deepEqual(recipe.parts.map(p => p.id), ['artist-model']);
  const restored = await addRecipe(reopened, recipe);
  assert.deepEqual(restored.characters.at(-1).appearance, reopened.characters[0].appearance);
  assert.throws(() => parseProject({ ...cast, parts: [] }), /missing|model/i);
});

test('old casts inherit neutral regional measurements and their existing wardrobe fit lock', () => {
  const cast = makeProject();
  const first = cast.characters[0];
  delete first.appearance.height;
  delete first.appearance.waistWidth;
  delete first.locks.body;
  first.locks.wardrobe = true;
  const [restored] = parseProject(cast).characters;
  assert.equal(restored.appearance.height, .5);
  assert.equal(restored.appearance.waistWidth, .5);
  assert.equal(restored.locks.body, true);
  first.appearance.height = null;
  assert.throws(() => parseProject(cast), /height/);
});

test('landmarks reprojected through thin source axes remain valid after saving', () => {
  const cast = makeProject();
  Object.assign(cast.characters[0].appearance, { fitUp: 'Z', fitFront: 'Y', fitLandmarks: { head: [0,.85,27.36] } });
  assert.deepEqual(parseProject(JSON.stringify(cast)).characters[0].appearance.fitLandmarks.head,[0,.85,27.36]);
  cast.characters[0].appearance.fitLandmarks.head[2]=Infinity;
  assert.throws(()=>parseProject(cast),/head/);
});
