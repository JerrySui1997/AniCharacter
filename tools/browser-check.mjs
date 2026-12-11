import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import validator from 'gltf-validator';
import {
  bundleProbe, chooseFile, fingerprint, frameHash, openSavedCast, openWorkspace, root, setRange, takeDownload,
} from './mmd/browser-fixture.mjs';

const { dir: run, editorPath, editor, browser, context, page, pageErrors, externalRequests } = await openWorkspace('browser-qa-');
const pinPath = path.join(root, 'assets', 'aster-pin.glb');
const inputs = {
  editor: await fingerprint(editorPath),
  pin: await fingerprint(pinPath),
};
await writeFile(path.join(run, 'inputs.json'), JSON.stringify(inputs, null, 2));
const value = (page, field) => page.locator(`[data-trait="${field}"]`).inputValue().then(Number);
const character = (project, name) => project.characters.find(entry => entry.name === name);
const selectCharacter = (page, name) => page.getByRole('button', { name: `Select ${name}`, exact: true }).click();
const closeTo = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1e-5, `${label}: wanted ${expected}, got ${actual}`);

async function downloadFrom(page, button, file) {
  return takeDownload(page, button, file && path.join(run, file));
}

async function saveProject(page, file) {
  const { data, suggestedFilename } = await downloadFrom(page, '#save-project', file);
  assert.match(suggestedFilename, /\.anichar$/);
  const project = JSON.parse(data.toString('utf8'));
  assert.equal(project.format, 'AniCharacter');
  return project;
}

async function downloadModel(page, format) {
  await page.locator('#export-avatar').click();
  await page.locator(`[name="export-format"][value="${format}"]`).check();
  assert.equal(await page.locator('#export-name').innerText(), 'Mira');
  const result = await downloadFrom(page, '#download-avatar', `Mira.${format}`);
  assert.equal(result.suggestedFilename, `Mira.${format}`);
  await page.locator('body:not([aria-busy])').waitFor();
  return result.data;
}

async function verifyCore(file, data, type) {
  const report = await validator.validateBytes(new Uint8Array(data), { uri: file, maxIssues: 0 });
  await writeFile(path.join(run, `${file}-validator.json`), JSON.stringify(report, null, 2));
  console.log(`Khronos ${file}: ${report.issues.numErrors} errors, ${report.issues.numWarnings} warnings.`);
  const manifest = JSON.parse(data.subarray(20, 20 + data.readUInt32LE(12)).toString('utf8'));
  assert.equal(data.readUInt32LE(0), 0x46546c67);
  assert.equal(manifest.asset.version, '2.0');
  assert.ok(manifest.images?.some(image => image.bufferView !== undefined && !image.uri && image.mimeType === 'image/png'));
  assert.ok(manifest.textures?.some(texture => texture.source >= 0));
  assert.ok(manifest.skins?.some(skin => skin.joints.length >= 20));
  if (type === 'vrm') assert.equal(manifest.extensions?.VRMC_vrm?.specVersion, '1.0');
  else assert.equal(manifest.extensions?.VRMC_vrm, undefined);
  return report;
}

function verifyDecoded(state, appearance, format) {
  assert.ok(state.skinnedMeshCount > 35, 'Expected separately skinned avatar layers.');
  assert.ok(state.allWeightsFinite && state.shapeWeightCount > 40);
  assert.equal(state.eyeWeights.length, 2);
  assert.ok(state.eyeWeights.every(eye => eye.blink === 0));
  assert.equal(state.mouthWeights.happy, 0);
  assert.equal(state.mouthWeights.aa, 0);
  assert.ok(state.pin.includes('pearl') && state.pin.includes('petal5'));
  assert.deepEqual(state.activeHairJoints, ['hairLeft', 'hairRight']);
  assert.ok(state.textures.some(texture => texture.width === 64 && texture.height === 64 &&
    texture.shades.includes(195) && texture.shades.includes(255)), 'Decoded checker fabric must contain dark and light texels.');
  const expectedJaw = .68 * appearance.jaw + (appearance.head === 'angular' ? .31 : 0);
  closeTo(state.faceWeights.jawTaper, Math.max(0, Math.min(1, expectedJaw)), 'Identity jaw weight');
  closeTo(state.eyeWeights[0].eyeScale, appearance.eyeSize, 'Identity eye weight');
  const { rig } = state;
  for (const [name, bone] of Object.entries(rig)) {
    assert.ok(bone, `Decoded rig is missing ${name}`);
    for (const xyz of bone.quaternion.slice(0, 3)) closeTo(xyz, 0, `${name} neutral rotation`);
    closeTo(Math.abs(bone.quaternion[3]), 1, `${name} neutral rotation`);
  }
  closeTo(rig.leftUpperArm.position[1], rig.leftHand.position[1], 'Neutral left arm y');
  closeTo(rig.rightUpperArm.position[1], rig.rightHand.position[1], 'Neutral right arm y');
  assert.ok(rig.leftHand.position[0] > .6 && rig.rightHand.position[0] < -.6);
  if (format === 'vrm') {
    assert.equal(state.vrmMeta?.name, 'Mira');
    assert.equal(state.vrmMeta.version, '1');
    assert.ok(state.vrmMeta.author);
    assert.ok(state.toonMaterialCount > 0, 'At least one procedural material should decode as real MToon.');
    assert.deepEqual(state.presetNames, ['blink', 'happy', 'aa']);
    assert.ok(state.springCount >= 2, 'Decoded VRM hair spring joints were missing.');
    assert.ok(state.expressionMovement.blink.every(distance => distance > .005), 'Blink must move both actual eye meshes.');
    assert.ok(state.expressionMovement.happy[0] > .001 && state.expressionMovement.aa[0] > .001, 'Smile and mouth opening must move mouth vertices.');
    closeTo(state.postFaceWeights.jawTaper, state.faceWeights.jawTaper, 'Jaw identity after VRM expression playback');
  } else {
    assert.equal(state.vrmMeta, null);
  }
}

try {
  await page.goto(editor);
  await page.locator('html[data-ready="true"]').waitFor();
  await openSavedCast(page);
  assert.ok(await page.locator('#problem').isHidden(), await page.locator('#problem').textContent());
  assert.match(await page.locator('#geometry-info').innerText(), /triangles.*bones/);
  assert.deepEqual(await page.locator('#roster .person').count(), 2);
  await page.locator('[data-section="face"]').click();
  const starterFrame = await frameHash(page);
  await setRange(page, '[data-trait="jaw"]', .77);
  assert.notEqual(await frameHash(page), starterFrame, 'Identity morphs must change actual canvas pixels.');
  await selectCharacter(page, 'Ren');
  await page.locator('[data-section="face"]').click();
  assert.notEqual(await value(page, 'jaw'), .77);
  await setRange(page, '[data-trait="jaw"]', .28);
  await selectCharacter(page, 'Mira');
  assert.equal(await value(page, 'jaw'), .77);
  const starting = await saveProject(page);

  await page.locator('#variation-tab').click();
  await page.locator('[data-lock="face"]').check();
  await page.locator('#seed').fill('382561');
  await page.locator('#apply-seed').click();
  const seeded = character(await saveProject(page), 'Mira');
  assert.equal(seeded.seed, 382561);
  assert.equal(seeded.locks.face, true);
  for (const key of ['head', 'jaw', 'eyeSize', 'browTilt', 'pupilSize']) {
    assert.equal(seeded.appearance[key], character(starting, 'Mira').appearance[key], key);
  }
  assert.notDeepEqual(seeded.appearance, character(starting, 'Mira').appearance);
  await page.locator('#reroll').click();
  const rerolled = character(await saveProject(page), 'Mira');
  assert.notEqual(rerolled.seed, seeded.seed);
  assert.equal(rerolled.appearance.jaw, .77);
  await page.locator('#seed').fill('382561');
  await page.locator('#apply-seed').click();
  const repeated = await saveProject(page);
  assert.deepEqual(character(repeated, 'Mira'), seeded);
  assert.deepEqual(character(repeated, 'Ren'), character(starting, 'Ren'));
  console.log('Cast edits, face lock, reroll and deterministic seed repeat verified.');

  await page.locator('[data-section="accessory"]').click();
  const mount = page.locator('[data-mount="accessory"]');
  await mount.selectOption('aster-pin');
  const original = await mount.inputValue();
  assert.equal(original, 'aster-pin');
  await chooseFile(page, '[data-import="accessory"]', pinPath);
  await page.waitForFunction(id => {
    const input = document.querySelector('[data-mount="accessory"]');
    return input?.value && input.value !== id && !document.body.hasAttribute('aria-busy');
  }, original);
  const imported = await mount.inputValue();
  await page.locator('#undo').click();
  assert.equal(await mount.inputValue(), original);
  assert.ok(!(await saveProject(page)).parts.some(part => part.id === imported));
  await page.locator('#redo').click();
  assert.equal(await mount.inputValue(), imported);
  await setRange(page, '[data-trait="accessoryX"]', .018);
  await setRange(page, '[data-trait="accessoryScale"]', 1.1);
  await page.locator('[data-section="hair"]').click();
  await page.locator('[data-choice="hair"][data-value="sweep"]').click();
  await page.locator('[data-section="wardrobe"]').click();
  await page.locator('[data-choice="fabric"][data-value="check"]').click();
  const portable = await saveProject(page, 'cast.anichar');
  assert.deepEqual(Buffer.from(portable.parts.find(part => part.id === imported).data, 'base64'), await readFile(pinPath));
  assert.equal(character(portable, 'Mira').appearance.accessoryX, .018);
  assert.equal(character(portable, 'Mira').appearance.accessoryScale, 1.1);
  assert.equal(character(portable, 'Mira').appearance.fabric, 'check');
  assert.equal(character(portable, 'Mira').appearance.hair, 'sweep');

  await page.locator('[data-section="face"]').click();
  await setRange(page, '[data-trait="jaw"]', .12);
  await selectCharacter(page, 'Ren');
  await chooseFile(page, '#open-project', path.join(run, 'cast.anichar'));
  await page.waitForFunction(() => document.querySelector('#stage-name')?.textContent === 'Mira' &&
    !document.body.hasAttribute('aria-busy'));
  assert.deepEqual(await saveProject(page), portable);
  assert.equal(await value(page, 'jaw'), .77);
  await page.locator('[data-section="accessory"]').click();
  assert.equal(await mount.inputValue(), imported);
  console.log('Real Aster pin import, undo/redo, fitted placement and portable save/reopen verified.');

  await page.locator('[data-section="pose"]').click();
  await page.getByLabel('Body pose').selectOption('rest');
  const neutralFrame = await frameHash(page);
  await setRange(page, '[data-expression="blink"]', 1);
  await setRange(page, '[data-expression="happy"]', .72);
  await setRange(page, '[data-expression="aa"]', .54);
  assert.notEqual(await frameHash(page), neutralFrame, 'Expression controls must change canvas pixels.');
  await page.locator('[data-frame="full"]').click();
  const restFull = await frameHash(page);
  await page.getByLabel('Body pose').selectOption('raised');
  assert.match(await page.locator('#pose-info').innerText(), /Arms raised/);
  assert.notEqual(await frameHash(page), restFull, 'Pose control must change full-body canvas pixels.');
  await page.screenshot({ path: path.join(run, 'editor-preview.png') });

  const downloads = new Map();
  for (const format of ['vrm', 'glb']) downloads.set(format, await downloadModel(page, format));
  assert.equal(await page.getByLabel('Body pose').inputValue(), 'raised');
  const decodedPage = await context.newPage();
  await decodedPage.addScriptTag({ content: await bundleProbe('tools/browser-model-inspect.mjs') });
  const reports = await Promise.all([...downloads].map(async ([format, data]) => [
    format, await verifyCore(`Mira.${format}`, data, format),
  ]));
  for (const [format, data] of downloads) {
    const state = await decodedPage.evaluate(args => globalThis.inspectDownloadedAvatar(args), {
      data: data.toString('base64'),
      vrm: format === 'vrm',
    });
    await writeFile(path.join(run, `Mira.${format}-decoded.json`), JSON.stringify(state, null, 2));
    verifyDecoded(state, character(portable, 'Mira').appearance, format);
    console.log(`Decoded ${format.toUpperCase()}: ${state.skinnedMeshCount} skinned meshes, ${state.shapeWeightCount} finite shape weights and ${state.pin.length} pin meshes.`);
  }
  for (const [format, report] of reports) {
    const issues = report.issues.messages.filter(issue => issue.severity <= 1);
    assert.equal(report.issues.numErrors + report.issues.numWarnings, 0,
      `${format.toUpperCase()} validator errors and warnings: ${JSON.stringify(issues.slice(0, 12))}`);
  }
  assert.equal(await fingerprint(editorPath), inputs.editor, 'The HTML changed during validation. Rerun browser QA.');
  assert.equal(await fingerprint(pinPath), inputs.pin, 'The pin fixture changed during validation. Rerun browser QA.');
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(externalRequests, []);
  console.log(`Browser QA passed. Evidence is in ${run}`);
} catch (error) {
  await page.screenshot({ path: path.join(run, 'failure.png') }).catch(() => {});
  console.error(`Browser QA failed. Evidence is in ${run}`);
  throw error;
} finally {
  await browser.close();
}

