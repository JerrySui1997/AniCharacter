import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { makeProject } from '../../src/project.mjs';
import { nodeResolver } from '../node-esbuild-resolver.mjs';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const fingerprint = async file => createHash('sha256').update(await readFile(file)).digest('hex');

export async function openWorkspace(prefix) {
  const cache = path.join(root, '.cache');
  await mkdir(cache, { recursive: true });
  const dir = await mkdtemp(path.join(cache, prefix));
  const editorPath = path.join(root, 'AniCharacter.html');
  const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  const browser = await chromium.launch({
    executablePath: process.env.BROWSER_PATH || (process.platform === 'win32' ? edge : undefined),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    headless: true,
    downloadsPath: dir,
  });
  const context = await browser.newContext({ acceptDownloads: true, offline: true, viewport: { width: 1440, height: 1000 } });
  context.setDefaultTimeout(25000);
  const page = await context.newPage();
  const pageErrors = [];
  const externalRequests = [];
  context.on('request', request => { if (/^https?:/.test(request.url())) externalRequests.push(request.url()); });
  page.on('pageerror', error => pageErrors.push(error.message));
  return { dir, editorPath, editor: pathToFileURL(editorPath).href, browser, context, page, pageErrors, externalRequests };
}

export async function setRange(page, selector, value) {
  await page.locator(selector).evaluate((input, number) => {
    input.value = String(number);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
  assert.equal(Number(await page.locator(selector).inputValue()), value);
}

export async function chooseFile(page, button, file) {
  const pending = page.waitForEvent('filechooser');
  await page.locator(button).click();
  await (await pending).setFiles(file);
}

/** Load the archived fixtures through the project opener used by customers with old casts. */
export async function openSavedCast(page,base='studio') {
  const project=makeProject(base);
  for(const character of project.characters)character.id='saved-'+character.id;
  project.activeId='saved-'+project.activeId;
  const data=(await readFile(path.join(root,'assets/aster-pin.glb'))).toString('base64');
  project.parts.push({id:'aster-pin',slot:'accessory',name:'Aster pin',data});
  const file='Saved '+base+'.anichar';
  await page.locator('#project-file').setInputFiles({
    name:file, mimeType:'application/json', buffer:Buffer.from(JSON.stringify(project)),
  });
  await page.waitForFunction(name=>document.querySelector('#toast')?.textContent==='Opened '+name+'.',file);
  await page.locator('body:not([aria-busy])').waitFor();
}

export async function takeDownload(page, button, destination) {
  const pending = page.waitForEvent('download');
  await page.locator(button).click();
  const download = await pending;
  if (destination) await download.saveAs(destination);
  return {
    data: await readFile(destination ?? await download.path()),
    suggestedFilename: download.suggestedFilename(),
  };
}

export async function frameHash(page) {
  const sample = await page.locator('#view').evaluate(async canvas => {
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
    const sample = document.createElement('canvas');
    sample.width = sample.height = 160;
    const context = sample.getContext('2d');
    context.drawImage(canvas, 0, 0, sample.width, sample.height);
    const bytes = context.getImageData(0, 0, sample.width, sample.height).data;
    let visible = 0;
    for (let index = 3; index < bytes.length; index += 4) if (bytes[index] > 200) visible++;
    return { visible, png: sample.toDataURL() };
  });
  assert.ok(sample.visible > 900, `Viewport has too little visible geometry (${sample.visible} pixels).`);
  return createHash('sha256').update(sample.png).digest('hex');
}

export async function bundleProbe(entry) {
  const built = await build({
    absWorkingDir: root,
    stdin: {
      contents: await readFile(path.join(root, entry), 'utf8'),
      resolveDir: path.dirname(path.join(root, entry)),
      sourcefile: path.basename(entry),
    },
    bundle: true, platform: 'browser', format: 'iife', write: false,
    plugins: [nodeResolver],
  });
  return built.outputFiles[0].text;
}
