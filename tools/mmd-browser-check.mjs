import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import validator from 'gltf-validator';
import {
  bundleProbe, chooseFile, fingerprint, frameHash, openSavedCast, openWorkspace, root, setRange, takeDownload,
} from './mmd/browser-fixture.mjs';

const GROZA = 'groza-v1';
const packPath = path.join(root, 'assets', 'local', 'groza-pack.js');
const packText = await readFile(packPath, 'utf8');
const match = packText.match(/^globalThis\.AniCharacterMmdPack\s*=\s*(\{.*\});\s*$/s);
assert.ok(match, 'Expected the local Groza pack emitted by tools/mmd/prepare.py.');
const pack = JSON.parse(match[1]);
assert.equal(pack.id, GROZA);
assert.match(pack.source.sourceSha256, /^[0-9a-f]{64}$/);
const source = Buffer.from(pack.data, 'base64');
const manifest = data => JSON.parse(data.subarray(20, 20 + data.readUInt32LE(12)).toString('utf8'));
const original = manifest(source);
const sourceSurfaceTriangles = Object.fromEntries(original.nodes.filter(node => node.extras?.surface).map(node => [
  node.extras.surface, original.accessors[original.meshes[node.mesh].primitives[0].indices].count / 3,
]));
assert.equal(Object.keys(sourceSurfaceTriangles).length, 17);
const sourceTriangleCount = Object.values(sourceSurfaceTriangles).reduce((total, count) => total + count, 0);
assert.equal(sourceTriangleCount, 44410, 'The local pack is expected to contain all retained source triangles.');
assert.deepEqual(original.skins.map(skin => skin.joints.length), [25]);

const { dir, editor, editorPath, browser, context, page, pageErrors, externalRequests } = await openWorkspace('mmd-browser-qa-');
const inputs = { editor: await fingerprint(editorPath), pack: await fingerprint(packPath) };
const consoleWarnings = [];
page.on('console', message => { if (['warning', 'error'].includes(message.type())) consoleWarnings.push(message.text()); });
await writeFile(path.join(dir, 'inputs.json'), JSON.stringify(inputs, null, 2));
const byId = (project, id) => project.characters.find(character => character.id === id);
const openFace = () => page.locator('[data-section="face"]').click();
const base = async () => { const cast=await project();return byId(cast,cast.activeId).appearance.base; };

async function project(file) {
  const { data, suggestedFilename } = await takeDownload(page, '#save-project', file && path.join(dir, file));
  assert.match(suggestedFilename, /\.anichar$/);
  const saved = JSON.parse(data.toString('utf8'));
  assert.equal(saved.format, 'AniCharacter');
  return saved;
}

async function selectCharacter(character) {
  await page.getByRole('button', { name: `Select ${character.name}`, exact: true }).click();
  assert.equal(await page.locator('#stage-name').innerText(), character.name);
}

async function exportModel(format, character, label = 'Groza-edited') {
  await page.locator('#export-avatar').click();
  assert.equal(await page.locator('#export-name').innerText(), character.name);
  assert.match(await page.locator('#source-terms').innerText(), /Sunborn Network Technology.*DesmondChan/i);
  await page.locator(`[name="export-format"][value="${format}"]`).check();
  const file = `${label}.${format}`;
  const payload = await takeDownload(page, '#download-avatar', path.join(dir, file));
  assert.ok(payload.suggestedFilename.endsWith('.' + format));
  await page.locator('body:not([aria-busy])').waitFor();
  return { ...payload, file };
}

function assertPublisher(label, value) {
  const text = JSON.stringify(value);
  assert.match(text, /Sunborn Network Technology/i, `${label} lost the original model credit.`);
  assert.match(text, /DesmondChan/i, `${label} lost the original rigging credit.`);
}

async function inspectCore({ file, data }, format) {
  const report = await validator.validateBytes(new Uint8Array(data), { uri: file, maxIssues: 0 });
  await writeFile(path.join(dir, file + '-validator.json'), JSON.stringify(report, null, 2));
  console.log(`Khronos ${format.toUpperCase()}: ${report.issues.numErrors} errors, ${report.issues.numWarnings} warnings.`);
  const problematic = report.issues.messages.filter(issue => issue.severity <= 1);
  assert.equal(problematic.length, 0, JSON.stringify(problematic.slice(0, 12)));
  const model = manifest(data);
  assertPublisher(format.toUpperCase() + ' asset', model.asset);
  assert.ok(model.images.length >= 5 && model.images.every(image => !image.uri && image.bufferView !== undefined));
  const mainSkin = model.skins[0].joints;
  assert.ok(mainSkin.length >= 25 && model.skins.every(skin => JSON.stringify(skin.joints) === JSON.stringify(mainSkin)));
  const exported = Object.fromEntries(model.nodes.filter(node => node.extras?.surface && node.mesh !== undefined).map(node => [
    node.extras.surface, model.accessors[model.meshes[node.mesh].primitives[0].indices].count / 3,
  ]));
  for (const [name, triangles] of Object.entries(sourceSurfaceTriangles)) assert.equal(exported[name], triangles, name);
  if (format === 'vrm') {
    assertPublisher('VRM metadata', model.extensions.VRMC_vrm.meta);
  } else {
    assert.equal(model.extensions?.VRMC_vrm, undefined);
  }
}

function inspectDecoded(details, format, appearance) {
  for (const [name, triangles] of Object.entries(sourceSurfaceTriangles)) {
    const surface = details.surfaces[name];
    assert.ok(surface, `Re-import lost ${name}.`);
    assert.equal(surface.triangles, triangles, name);
    assert.ok(surface.hasUv && surface.jointCount >= 25);
    assert.ok(Object.values(surface.weights).every(Number.isFinite));
    assert.ok(surface.texture?.width >= 256 && surface.texture.uniqueColors > 12, `${name} lost its original diffuse image.`);
  }
  assert.deepEqual(details.surfaces.Iris.joints, ['leftEye', 'rightEye']);
  const ponytail = details.surfaces.Ponytail;
  assert.ok(ponytail.joints.includes('hairLeft') && ponytail.joints.includes('hairRight'));
  assert.ok(details.surfaces.Iris.texture.minAlpha <= 207 && details.surfaces.Iris.texture.translucentPixels >= 2000,
    'The original iris alpha was dropped.');
  for (const [name, bone] of Object.entries(details.rig)) {
    assert.ok(bone.position.every(Number.isFinite));
    assert.ok(bone.quaternion.slice(0, 3).every(value => Math.abs(value) < 1e-5), `${name} exported its preview rotation.`);
    assert.ok(Math.abs(Math.abs(bone.quaternion[3]) - 1) < 1e-5);
  }
  for (const side of ['left', 'right']) {
    const upper = details.rig[side + 'UpperArm'].position;
    const wrist = details.rig[side + 'Hand'].position;
    assert.ok(Math.abs(upper[1] - wrist[1]) < 1e-5 && Math.abs(upper[2] - wrist[2]) < 1e-5, `${side} arm was not in neutral T-pose.`);
  }
  assert.ok(details.rig.leftHand.position[0] > .56 && details.rig.rightHand.position[0] < -.56);
  for (const surface of ['Face', 'Sclera', 'Lashes', 'Mouth']) {
    for (const preset of ['blink', 'happy', 'aa']) assert.equal(details.surfaces[surface].weights[preset] ?? 0, 0);
  }
  const jaw = Math.min(1, .68 * appearance.jaw + (appearance.head === 'angular' ? .31 : 0));
  assert.ok(Math.abs(details.surfaces.Face.weights.jawTaper - jaw) < 1e-5);
  assert.equal(details.faceAfter.jawTaper, details.surfaces.Face.weights.jawTaper);
  assert.equal(details.blinkWeight, 1);
  for (const [eye, open] of details.open.entries()) {
    assert.ok(open.iris > 200 && open.sclera > 80, `Eye ${eye + 1} did not open visibly.`);
    assert.ok(details.closed[eye].iris <= 6 && details.closed[eye].sclera <= 8,
      `Eye ${eye + 1} leaked visible surfaces during native blink: ${JSON.stringify(details.closed[eye])}.`);
  }
  assert.ok(details.motion.happy > .001 && details.motion.aa > .001);
  assertPublisher('Re-imported model', details.asset);
  if (format === 'vrm') {
    assert.equal(details.meta?.metaVersion, '1');
    assertPublisher('Re-imported VRM meta', details.meta);
    assert.deepEqual(details.presets, ['blink', 'happy', 'aa']);
    assert.ok(details.springCount >= 2);
  }
}

try {
  await page.goto(editor);
  await page.locator('html[data-ready="true"]').waitFor();
  assert.ok(await page.locator('#problem').isHidden(), await page.locator('#problem').textContent());
  assert.equal(await page.locator('script[src="assets/local/groza-pack.js"]').count(), 1);
  await page.locator('#create-character').click();
  await page.locator('#creator-body').selectOption('groza-mmd');
  await page.locator('#create-dialog').getByRole('button', { name: 'Create character', exact: true }).click();
  await page.locator('#create-dialog').waitFor({ state: 'hidden' });
  assert.equal(await base(),GROZA);
  await openSavedCast(page,GROZA);
  await openFace();
  const starter = await project();
  assert.equal(starter.characters.length, 2);
  const first = byId(starter, starter.activeId);
  const second = starter.characters.find(entry => entry.id !== first.id);
  assert.notDeepEqual(first.appearance, second.appearance);
  assert.notEqual(first.appearance.outfit, second.appearance.outfit);
  for (const character of [first, second]) {
    assert.equal(character.appearance.base, GROZA);
    await selectCharacter(character);
    assert.equal(await base(), GROZA);
    const statistics = await page.locator('#geometry-info').innerText();
    assert.ok(Number(statistics.split(' ')[0].replace(/\D/g, '')) >= sourceTriangleCount,
      `${character.name}'s outfit lost source mesh triangles: ${statistics}`);
  }
  const alternateOutfit = await exportModel('glb', second, 'Groza-alternate-outfit');
  await inspectCore(alternateOutfit, 'glb');
  const secondFrame = await frameHash(page);
  await setRange(page, '[data-trait="jaw"]', .29);
  await selectCharacter(first);
  assert.notEqual(await frameHash(page), secondFrame, 'The default two MMD cast variants look identical.');
  await setRange(page, '[data-trait="jaw"]', .73);
  await page.locator('#variation-tab').click();
  await page.locator('[data-lock="face"]').check();
  await page.locator('#seed').fill('195323');
  await page.locator('#apply-seed').click();
  const seeded = byId(await project(), first.id);
  assert.equal(seeded.appearance.base, GROZA);
  assert.equal(seeded.appearance.jaw, .73);
  assert.equal(seeded.locks.face, true);
  await page.locator('#reroll').click();
  assert.equal(byId(await project(), first.id).appearance.jaw, .73);
  await page.locator('#seed').fill('195323');
  await page.locator('#apply-seed').click();
  assert.deepEqual(byId(await project(), first.id), seeded);
  await page.locator('[data-section="hair"]').click();
  await page.locator('[data-choice="hair"][data-value="sweep"]').click();
  await page.locator('[data-section="wardrobe"]').click();
  await page.locator('[data-choice="outfit"][data-value="jacket"]').click();
  await page.locator('[data-choice="fabric"][data-value="check"]').click();
  const saved = await project('Groza-cast.anichar');
  assert.equal(byId(saved, second.id).appearance.jaw, .29);
  assert.ok(saved.characters.every(character => character.appearance.base === GROZA));
  await page.waitForFunction(() => document.querySelector('#save-status')?.textContent === 'Saved locally');
  await page.reload();
  await page.locator('html[data-ready="true"]').waitFor();
  assert.equal(await base(), GROZA);
  assert.deepEqual(await project(), saved);
  await setRange(page, '[data-trait="jaw"]', .21);
  await chooseFile(page, '#open-project', path.join(dir, 'Groza-cast.anichar'));
  await page.waitForFunction(() => !document.body.hasAttribute('aria-busy') &&
    Number(document.querySelector('[data-trait="jaw"]')?.value) === .73);
  assert.deepEqual(await project(), saved);
  console.log('Two source-backed cast entries, independent edits, locks, repeatable seeds and both persistence routes verified.');

  await openFace();
  assert.equal(await base(), GROZA);
  await page.locator('[data-section="pose"]').click();
  await page.getByLabel('Body pose').selectOption('rest');
  const openFrame = await frameHash(page);
  await setRange(page, '[data-expression="blink"]', 1);
  assert.notEqual(await frameHash(page), openFrame);
  await page.screenshot({ path: path.join(dir, 'native-blink.png') });
  await setRange(page, '[data-expression="happy"]', .63);
  await setRange(page, '[data-expression="aa"]', .46);
  await page.getByLabel('Body pose').selectOption('raised');
  const downloads = new Map();
  for (const format of ['glb', 'vrm']) downloads.set(format, await exportModel(format, first));
  await Promise.all([...downloads].map(([format, file]) => inspectCore(file, format)));
  const probe = await context.newPage();
  await probe.addScriptTag({ content: await bundleProbe('tools/mmd/inspect-model.mjs') });
  for (const [format, file] of downloads) {
    const details = await probe.evaluate(args => globalThis.inspectMmdDownload(args), {
      data: file.data.toString('base64'), asVrm: format === 'vrm',
    });
    await writeFile(path.join(dir, file.file + '-decoded.json'), JSON.stringify(details, null, 2));
    inspectDecoded(details, format, byId(saved, first.id).appearance);
    console.log(`${format.toUpperCase()} independently decoded 17 textured surfaces, neutral rig and visible-eye counts ${JSON.stringify({ open: details.open, closed: details.closed })}.`);
  }
  assert.equal(await fingerprint(editorPath), inputs.editor, 'Editor changed during QA. Rerun against the final build.');
  assert.equal(await fingerprint(packPath), inputs.pack, 'The local source pack changed during QA. Rerun.');
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(externalRequests, []);
  console.log(`MMD browser QA passed. Evidence is in ${dir}`);
} catch (error) {
  await page.screenshot({ path: path.join(dir, 'failure.png') }).catch(() => {});
  await writeFile(path.join(dir, 'browser-errors.json'), JSON.stringify({ pageErrors, consoleWarnings }, null, 2));
  console.error(`MMD browser QA failed. Evidence is in ${dir}`);
  throw error;
} finally {
  await browser.close();
}

