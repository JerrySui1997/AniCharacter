import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { unzipSync } from 'three/addons/libs/fflate.module.js';
import { frameHash, openWorkspace, root, setRange, takeDownload } from './mmd/browser-fixture.mjs';
import { readGlb } from '../src/import/glb.mjs';

const { dir, editor, browser, page, pageErrors, externalRequests } = await openWorkspace('creator-qa-');

const create = page => page.getByRole('button', { name: 'Create New Character', exact: true });
const setup = page => page.getByRole('dialog', { name: 'New character', exact: true });
const body = page => setup(page).getByLabel('Body', { exact: true });
const face = page => setup(page).getByLabel('Face', { exact: true });
const roster = page => page.getByRole('group', { name: 'Characters', exact: true });
const idle = page => page.locator('body:not([aria-busy])').waitFor();
const section = (page, id) => page.locator(`[data-section="${id}"]`).click();

async function newOfflinePage(viewport) {
  // Chromium shares local file storage across tabs in the same context.
  const context = await browser.newContext({ acceptDownloads: true, offline: true, viewport });
  context.on('request', request => { if (/^https?:/.test(request.url())) externalRequests.push(request.url()); });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  return { context, page };
}

async function openCreator(page, url) {
  await page.goto(url);
  await page.locator('html[data-ready=true]').waitFor();
  assert.equal(await create(page).count(), 1, 'The creator must have one entry point.');
  assert.ok(await create(page).isEnabled());
  assert.ok(await body(page).isHidden());
  assert.ok(await face(page).isHidden());
  assert.equal(await roster(page).getByRole('button').count(), 0, 'A fresh cast waits for the create action.');
}

async function openSetup(page) {
  await create(page).click();
  assert.ok(await setup(page).isVisible(), 'Create New Character opens a setup dialog before adding to the cast.');
  assert.equal(await setup(page).locator('select').count(), 2);
  assert.equal(await setup(page).locator('input[type=range]').count(), 0);
  assert.ok(await body(page).isEnabled());
  assert.ok(await face(page).isEnabled());
}

async function confirmCharacter(page) {
  await setup(page).getByRole('button', { name: 'Create character', exact: true }).click();
  await idle(page);
  assert.ok(await setup(page).isHidden(), await page.locator('#create-error').textContent());
  assert.ok(await page.getByRole('complementary', { name: 'Inspector' }).isVisible());
  assert.ok(await page.locator('[data-trait=height]:visible').isEnabled());
}

async function assertStudioFace(page, name) {
  await section(page, 'face');
  assert.equal(await page.locator(`[data-standard-identity="${name}"]`).getAttribute('aria-pressed'), 'true');
  assert.ok(await page.locator('[data-identity-weight]:visible').count() > 0);
  assert.ok(await page.locator('[data-face-feature=eyeWidth]:visible').isEnabled());
}

try {
  await openCreator(page, editor);
  await openSetup(page);
  await setup(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(await roster(page).getByRole('button').count(), 0);
  await openSetup(page);
  assert.equal(await body(page).locator('option:checked').textContent(), 'Standard Body');
  assert.equal(await face(page).inputValue(), 'Kestern');
  assert.equal(await face(page).locator('option').count(), 8);
  await face(page).selectOption('Eri');
  assert.equal(await body(page).locator('option').count(), 1);
  assert.equal(await face(page).inputValue(), 'Eri', 'Changing compatible bodies keeps the selected face.');
  await confirmCharacter(page);
  assert.equal(await page.locator('#studio-body-switch').inputValue(), 'fixed');
  const firstBody = await frameHash(page);
  await setRange(page, '[data-trait=height]', .66);
  assert.notEqual(await frameHash(page), firstBody, 'A body dial changes the created character.');
  await assertStudioFace(page, 'Eri');
  const firstFace = await frameHash(page);
  await setRange(page, '[data-face-feature=eyeWidth]', .67);
  assert.notEqual(await frameHash(page), firstFace, 'A facial feature dial changes the created character.');
  await section(page, 'hair');
  const gallery = page.getByRole('group', { name: 'Hairstyle', exact: true });
  const hairstyles = ['Glacier High Ponytail', 'Silver Sweep Bob', 'Raven Wave Crop', 'Pearl Feather Bob'];
  assert.deepEqual(await gallery.getByRole('button').allTextContents(), [...hairstyles, 'No hair']);
  await page.waitForFunction(() => {
    const images = [...document.querySelectorAll('#standard-hair-grid img')];
    return images.length === 4 && images.every(image => image.complete && image.naturalWidth > 0);
  });
  await page.locator('[data-frame=portrait]').click();
  const views = new Set([await frameHash(page)]);
  for (const name of hairstyles) {
    const choice = gallery.getByRole('button',{ name, exact:true });
    await choice.click();
    assert.equal(await choice.getAttribute('aria-pressed'),'true');
    views.add(await frameHash(page));
  }
  assert.equal(views.size, 5, 'Each hairstyle changes the viewport.');
  await page.screenshot({ path:path.join(dir,'hairstyle-picker.png') });
  await section(page, 'pose');
  assert.ok(await page.locator('[data-expression=blink]:visible').isEnabled());

  await openSetup(page);
  assert.equal(await page.locator('#roster button').count(), 1, 'Setup does not add a cast member until confirmed.');
  assert.equal(await body(page).locator('option:checked').textContent(), 'Standard Body');
  await confirmCharacter(page);
  assert.equal(await roster(page).getByRole('button').count(), 2);
  assert.equal(await page.locator('#studio-body-switch').inputValue(), 'fixed');
  const handSize = page.locator('[data-trait=handSize]');
  const standardHandSize = Number(await handSize.inputValue());
  assert.equal(standardHandSize, .5);
  await page.locator('#reset-body').click();
  assert.equal(Number(await handSize.inputValue()), .5);
  await page.locator('#body-preset').selectOption('Standard Body');
  assert.equal(Number(await handSize.inputValue()), standardHandSize);
  await assertStudioFace(page, 'Kestern');
  await roster(page).getByRole('button', { name: 'Select Character 1', exact: true }).click();
  assert.equal(await page.locator('#studio-body-switch').inputValue(), 'fixed');
  await assertStudioFace(page, 'Eri');
  assert.equal(Number(await page.locator('[data-face-feature=eyeWidth]').inputValue()), .67);

  await page.getByText('Saved locally', { exact: true }).waitFor();
  await page.reload();
  await page.locator('html[data-ready=true]').waitFor();
  assert.equal(await roster(page).getByRole('button').count(), 2);
  assert.equal(await page.locator('#studio-body-switch').inputValue(), 'fixed');
  await assertStudioFace(page, 'Eri');
  assert.equal(Number(await page.locator('[data-face-feature=eyeWidth]').inputValue()), .67);

  await page.getByRole('button', { name: 'Export avatar', exact: true }).click();
  await page.locator('[name=export-format][value=recipe]').check();
  const recipe = await takeDownload(page, '#download-avatar');
  assert.equal(JSON.parse(recipe.data).appearance.identityWeights.Eri, 1);
  assert.equal(JSON.parse(recipe.data).appearance.faceFeatures.eyeWidth, .67);
  assert.equal(JSON.parse(recipe.data).appearance.standardHair, 'Pearl Feather Bob');
  await page.getByRole('button', { name: 'Export avatar', exact: true }).click();
  await page.locator('[name=export-format][value=glb]').check();
  const { json } = readGlb((await takeDownload(page, '#download-avatar')).data);
  const exportedHair = json.asset.extras.aniStandard.hair;
  assert.equal(exportedHair.selected, 'Pearl Feather Bob');
  for (const {primitives} of json.meshes) {
    for (const primitive of primitives) {
      const info = primitive.extras?.aniHair;
      if (info) assert.equal(primitive.material, info.style===exportedHair.selected?info.material:exportedHair.hiddenMaterial);
    }
  }
  const saved = await takeDownload(page, '#save-project');
  const characters = JSON.parse(saved.data).characters;
  assert.equal(characters.length, 2);
  assert.equal(characters[1].appearance.handSize, standardHandSize);
  for (const dial of ['footSize', 'footLength', 'footWidth']) {
    assert.equal(characters[1].appearance[dial], .5);
  }

  const { context: fresh, page: reopened } = await newOfflinePage();
  try {
    await openCreator(reopened, editor);
    await reopened.locator('#project-file').setInputFiles({
      name: recipe.suggestedFilename, mimeType: 'application/json', buffer: recipe.data,
    });
    await reopened.getByRole('complementary', { name: 'Inspector' }).waitFor();
    await idle(reopened);
    assert.equal(await reopened.locator('#studio-body-switch').inputValue(), 'fixed');
    await assertStudioFace(reopened, 'Eri');
    await section(reopened, 'hair');
    assert.equal(await reopened.getByRole('button',{ name:'Pearl Feather Bob', exact:true }).getAttribute('aria-pressed'),'true');
  } finally {
    await fresh.close();
  }

  const archive = unzipSync(await readFile(path.join(root, 'output', 'AniCharacter Studio.zip')));
  const portablePath = path.join(dir, 'Portable.html');
  await writeFile(portablePath, archive['AniCharacter.html']);
  const { page: portable } = await newOfflinePage({ width: 390, height: 844 });
  await openCreator(portable, pathToFileURL(portablePath).href);
  await openSetup(portable);
  await body(portable).selectOption({ label: 'Studio body' });
  await face(portable).selectOption({ label: 'Angular' });
  await confirmCharacter(portable);
  assert.equal(Number(await portable.locator('[data-trait=build]').inputValue()), .5);
  await section(portable, 'face');
  assert.equal(await portable.locator('[data-choice=head][data-value=angular]').getAttribute('aria-pressed'), 'true');
  assert.ok(await portable.locator('[data-trait=jaw]:visible').isEnabled());
  await frameHash(portable);
  assert.ok(await portable.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  assert.deepEqual(pageErrors, []);
  assert.deepEqual(externalRequests, []);
  console.log('Body and Face setup, full editing, and saved cast reopening passed in the browser.');
} finally {
  await browser.close();
}
