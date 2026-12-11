import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installedCharacterScript } from '../tools/standardize/local-library.mjs';
import { GlbWriter } from '../src/import/glb.mjs';

test('local registration exposes a second body only when its asset exists', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'anicharacter-local-library-'));
  const directory = path.join(root, 'assets/local/standardized');
  try {
    await mkdir(directory, { recursive: true });
    const source = path.join(directory, 'Studio character.glb');
    const glb = new GlbWriter({ asset: { version: '2.0', extras: { aniStandard: { version: 1 } } } }).finish();
    await writeFile(source, glb);
    await writeFile(path.join(directory, 'All eight faces.anirecipe'), '{}');
    await copyFile(source, path.join(directory, 'Groza base.glb'));
    assert.equal(await installedCharacterScript(root), '');
    await copyFile(source, path.join(directory, 'Fixed body.glb'));
    const fixed = await installedCharacterScript(root);
    assert.doesNotMatch(fixed, /"id":"(?:groza|stylized|original|p2-reference|p2-blockout)"/);
    assert.match(fixed, /"name":"Standard Body"/);
    assert.match(fixed, /"global":"AniCharacterFixedBodyPack"/);
    assert.match(await readFile(path.join(directory, 'fixed-body-data.js'), 'utf8'), /^globalThis\.AniCharacterFixedBodyData=/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
