import test from 'node:test';
import assert from 'node:assert/strict';
import { upgradeInstalledStandard, upgradeInstalledFixedBody, resolveLegacyStandardRecipe, OLD_STANDARD_SHA, PREVIOUS_BODY_STANDARD_SHA, PREVIOUS_SCULPT_STANDARD_SHA, PREVIOUS_FIXED_BODY_SHA } from '../src/standard-startup.mjs';

test('fixed body upgrade preserves customized cast and ignores custom-named copies', async () => {
  const stock = { id: 'fixed', name: 'Fixed body', slot: 'character', data: 'old' };
  const custom = { ...stock, id: 'custom', name: 'My model' };
  const characters = [{ id: 'person', appearance: { characterModel: 'fixed', identityWeights: { Mishu: .4 } } }];
  const project = { parts: [stock, custom], characters };
  const digest = async part => part.data === 'old' ? PREVIOUS_FIXED_BODY_SHA : 'new';
  const updated = await upgradeInstalledFixedBody(project, digest, async () => 'new');
  assert.equal(updated.parts[0].data, 'new');
  assert.strictEqual(updated.parts[1], custom);
  assert.strictEqual(updated.characters, characters);
  assert.strictEqual(await upgradeInstalledFixedBody(project, digest, async () => 'old'), project);
});

test('the previous Standard Body upgrades to the reconstructed hair catalog', async () => {
  const previous = 'a75e881be75ab4ec85510ef500ad253a4f32a1b7344d60e8d8d05a38d7a8cc8b';
  const stock = { id: 'fixed', name: 'Standard Body', slot: 'character', data: previous };
  const project = { parts: [stock], characters: [{ appearance: { characterModel: stock.id, standardHair: 'Telimia' } }] };
  const digest = async part => part.data;
  const upgraded = await upgradeInstalledFixedBody(project, digest, async () => 'new');
  assert.equal(upgraded.parts[0].data, 'new');
  assert.strictEqual(upgraded.characters, project.characters);
  const expected = { name: stock.name, slot: stock.slot, sha256: previous };
  assert.strictEqual(await resolveLegacyStandardRecipe(expected, upgraded.parts, digest,
    () => assert.fail('Wrong body pack'), () => ({ sha: 'new' })), upgraded.parts[0]);
});

test('earlier Raven revisions upgrade without changing the saved hairstyle selection', async () => {
  for (const previous of [
    '9bda6cf1e7d4fbc1e72809443c7aa152d75085f5ea0db4dffd0a86803a2cdbf4',
    '04fdf1af2086236457a219f7a1866a3ce535a3db05b0e8a3267f50d2318e1bf2',
    '99cdf218b1c05790b22ce9979c436a51c42f3034ea97c463c4e7a444fa888043',
    '863fbb9aedb65dc0d97620e91beb6d93b176a7c34400eec3efd861b28c5d8e58',
  ]) {
    const stock = { id: 'fixed', name: 'Standard Body', slot: 'character', data: previous };
    const project = { parts: [stock], characters: [{ appearance: { characterModel: stock.id, standardHair: 'Raven Wave Crop' } }] };
    const digest = async part => part.data;
    const upgraded = await upgradeInstalledFixedBody(project, digest, async () => 'current');
    assert.equal(upgraded.parts[0].data, 'current');
    assert.strictEqual(upgraded.characters, project.characters);
    const expected = { name: stock.name, slot: stock.slot, sha256: previous };
    assert.strictEqual(await resolveLegacyStandardRecipe(expected, upgraded.parts, digest,
      () => assert.fail('Wrong body pack'), () => ({ sha: 'current' })), upgraded.parts[0]);
  }
});

test('upgrade changes only the exact legacy installed asset and preserves character settings', async () => {
  const installed = {
    id: 'installed', slot: 'character', name: 'Standard character', data: 'old', sourceFormat: 'glb',
  };
  const custom = {
    id: 'custom', slot: 'character', name: 'My custom source', data: 'old', sourceFormat: 'glb',
  };
  const character = {
    id: 'a', name: 'My person', appearance: {
      characterModel: 'installed', identityWeights: { Mishu: .4 }, standardHair: 'None', height: .7,
    },
  };
  const project = { characters: [character], parts: [installed, custom] };
  let loads = 0;
  const digest = async part => part.data === 'old' ? OLD_STANDARD_SHA : 'new';
  const result = await upgradeInstalledStandard(project, digest, async () => {
    loads++;
    return 'new';
  });

  assert.equal(result.parts[0].data, 'new');
  assert.strictEqual(result.parts[1], custom);
  assert.strictEqual(result.characters, project.characters);
  assert.equal(character.appearance.identityWeights.Mishu, .4);
  assert.equal(loads, 1);

  const again = await upgradeInstalledStandard(result, digest, async () => {
    throw Error('The replacement should not be loaded on reopen.');
  });
  assert.strictEqual(again, result);
});

test('legacy recipe fallback requires the official name, slot, hash and verified installed bytes', async () => {
  const installed = { id: 'stock', name: 'Standard character', slot: 'character', data: 'current' };
  const custom = { ...installed, id: 'custom', name: 'Custom' };
  const digest = async part => part.data;
  const load = async () => ({ sha: 'current' });
  for (const sha256 of [OLD_STANDARD_SHA, PREVIOUS_BODY_STANDARD_SHA, PREVIOUS_SCULPT_STANDARD_SHA]) {
    const expected = { name: 'Standard character', slot: 'character', sha256 };
    assert.strictEqual(await resolveLegacyStandardRecipe(expected, [custom, installed], digest, load), installed);
    assert.equal(await resolveLegacyStandardRecipe({ ...expected, name: 'Custom' }, [installed], digest, load), null);
    assert.equal(await resolveLegacyStandardRecipe(expected, [custom], digest, load), null);
    assert.equal(await resolveLegacyStandardRecipe(expected, [installed], digest, async () => null), null);
  }
});

test('previous Fixed body recipes resolve to the installed hand revision', async () => {
  const expected = { name: 'Fixed body', slot: 'character', sha256: PREVIOUS_FIXED_BODY_SHA };
  const installed = { ...expected, id: 'fixed', data: 'current' };
  const match = (source, part) => resolveLegacyStandardRecipe(source, [part], p => p.data,
    () => assert.fail('Wrong body pack'), () => ({ sha: 'current' }));
  assert.equal(await match(expected, installed), installed);
  assert.equal(await match({ ...expected, sha256: 'custom' }, installed), null);
  assert.equal(await match(expected, { ...installed, data: 'custom' }), null);
});

test('previous sculpt migrates stock only and preserves the cast', async () => {
  const stock = { id: 'stock', slot: 'character', name: 'Standard character', data: 'old' };
  const custom = { ...stock, id: 'custom', name: 'Custom' };
  const characters = [{ id: 'person', appearance: { characterModel: 'stock', height: .7 } }];
  const project = { parts: [stock, custom], characters };
  const digest = async part => part.data === 'old' ? PREVIOUS_SCULPT_STANDARD_SHA : 'new';
  const result = await upgradeInstalledStandard(project, digest, async () => 'new');
  assert.equal(result.parts[0].data, 'new');
  assert.strictEqual(result.parts[1], custom);
  assert.strictEqual(result.characters, characters);
});

test('a cast with no installed legacy part remains unchanged without loading assets', async () => {
  const project = { parts: [{ slot: 'character', name: 'Imported', data: 'x' }], characters: [] };
  const result = await upgradeInstalledStandard(project, async () => OLD_STANDARD_SHA, async () => {
    throw Error('A custom import must not trigger the installed-model loader.');
  });
  assert.strictEqual(result, project);
});

test('the previous unclothed stock is eligible but a custom-named copy is not', async () => {
  const previous = {
    id: 'installed', slot: 'character', name: 'Standard character', data: 'previous', sourceFormat: 'glb',
  };
  const custom = { ...previous, id: 'custom', name: 'My personal copy' };
  const project = { parts: [previous, custom], characters: [] };
  const digest = async part => part.data === 'previous'
    ? '08caaead1434daf0b4411f93e2590cf6934cd3d99761fe5e867a65b105072050'
    : 'replacement';
  const changed = await upgradeInstalledStandard(project, digest, async () => 'new');
  assert.equal(changed.parts[0].data, 'new');
  assert.strictEqual(changed.parts[1], custom);
  const unchanged = await upgradeInstalledStandard(project, digest, async () => 'previous');
  assert.strictEqual(unchanged, project);
});
