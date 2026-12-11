import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { unzipSync } from 'three/addons/libs/fflate.module.js';
import validator from 'gltf-validator';
import { openSavedCast, openWorkspace, frameHash, takeDownload, chooseFile, setRange, bundleProbe, root } from './mmd/browser-fixture.mjs';

const {dir,page,editor,browser,externalRequests,pageErrors}=await openWorkspace('open-qa-');
const published=unzipSync(await readFile(path.join(root,'output','AniCharacter Studio.zip')));
const html=Buffer.from(published['AniCharacter.html']);
const localPage=path.join(dir,'AniCharacter.html');
await writeFile(localPage,html);
const results=[];
const jsonOf=data=>JSON.parse(data.subarray(20,20+data.readUInt32LE(12)).toString('utf8'));

async function download(format,file){
  await page.locator('#export-avatar').click();
  await page.locator(`[name="export-format"][value="${format}"]`).check();
  const {data}=await Promise.race([
    takeDownload(page,'#download-avatar',file),
    page.locator('#toast.error:visible').waitFor().then(async()=>{throw Error(await page.locator('#toast').innerText());}),
  ]);
  await page.locator('body:not([aria-busy])').waitFor();
  return data;
}
async function verifyModel(data,format,name){
  const parsed=jsonOf(data);
  assert.equal(parsed.asset.extras.source.license,'CC0-1.0');
  assert.equal(parsed.asset.extras.source.model,name);
  assert.ok(!JSON.stringify(parsed.asset).includes('Groza'));
  const checked=await validator.validateBytes(new Uint8Array(data),{maxIssues:0});
  const issues=checked.issues;
  await writeFile(path.join(dir,`${name.replace(/\W/g,'_')}-${format}-validation.json`),JSON.stringify(issues,null,2));
  assert.equal(issues.numErrors,0,JSON.stringify(issues.messages.filter(i=>i.severity===0).slice(0,4)));
  assert.equal(issues.numWarnings,0,JSON.stringify(issues.messages.filter(i=>i.severity===1).slice(0,4)));
  if(format==='vrm'){
    const vrm=parsed.extensions.VRMC_vrm;
    assert.equal(vrm.meta.allowRedistribution,true);
    assert.equal(vrm.meta.commercialUsage,'corporation');
    assert.equal(vrm.meta.modification,'allowModificationRedistribution');
    for(const name of ['head','leftHand','rightHand','leftFoot','rightFoot'])assert.ok(vrm.humanoid.humanBones[name]);
    for(const name of ['blink','happy','aa'])assert.ok(vrm.expressions.preset[name].morphTargetBinds.length);
    const nativeControls=[...Object.keys(vrm.expressions.preset),...Object.keys(vrm.expressions.custom??{})];
    assert.equal(nativeControls.length,name==='Eden #4115'?17:7);
    const read=await page.evaluate(bytes=>globalThis.openVrm(bytes),data.toString('base64'));
    assert.ok(read.meshes>5&&read.moved>0,JSON.stringify(read));
  }
  return parsed;
}
try {
  const portablePage=pathToFileURL(localPage).href;
  await page.goto(portablePage);
  await page.locator('html[data-ready="true"]').waitFor();
  assert.ok(await page.locator('#problem').isHidden());
  assert.equal(await page.locator('#roster .person').count(),0);
  assert.equal(await page.locator('#add-styled-character,#base').count(),0);
  await page.locator('#create-character').click();
  assert.equal(await page.locator('#creator-body option[value=groza-mmd]').count(),0);
  assert.equal(await page.locator('#creator-body option[value=girush]').textContent(),'Girush Young Warrior');
  await page.locator('#cancel-create').click();
  assert.ok(!Object.keys(published).some(n=>/eden|hiyori|amarillo|groza/i.test(n)));
  assert.equal(await page.locator('script[src]').count(),0);
  await page.goto(editor);
  await page.locator('html[data-ready="true"]').waitFor();
  await page.addScriptTag({content:await bundleProbe('tools/open-vrm-inspect.mjs')});
  for(const [id,upstream] of [['amarillo-v1','Blender-Chan (Free)'],['open-v1','Eden #4115']]){
    await openSavedCast(page,id);
    await page.locator('[data-section=face]').click();
    await page.locator('[data-frame=portrait]').click();
    await page.locator('#camera-view').selectOption('front');
    const front=await frameHash(page);
    const photo=path.join(dir,id+'-front.png');
    await page.screenshot({path:photo});
    await page.locator('[data-frame=full]').click();
    await frameHash(page);await page.screenshot({path:path.join(dir,id+'-full.png')});
    await page.locator('[data-frame=portrait]').click();
    await page.locator('#camera-view').selectOption('threeQuarter');
    await frameHash(page);await page.screenshot({path:path.join(dir,id+'-quarter.png')});
    await page.locator('#camera-view').selectOption('front');
    await page.locator('[data-section=pose]').click();
    await setRange(page,'[data-expression=blink]',1);
    assert.notEqual(await frameHash(page),front);
    await page.screenshot({path:path.join(dir,id+'-blink.png')});
    await page.locator('#pose').selectOption('raised');
    const glb=await download('glb',path.join(dir,id+'.glb'));
    const vrm=await download('vrm',path.join(dir,id+'.vrm'));
    const manifest=await verifyModel(glb,'glb',upstream);
    await verifyModel(vrm,'vrm',upstream);
    const recipe=JSON.parse(await download('recipe',path.join(dir,id+'.anirecipe')));
    assert.equal(recipe.appearance.base,id);
    assert.equal(recipe.parts.length,0);
    assert.ok(JSON.stringify(recipe).length<10000);
    await page.locator('#reset-preview').click();
    await page.locator('[data-section=hair]').click();
    for(const [section,slot,mount] of [['hair','hair','customHair'],['wardrobe','garment','customGarment']]){
      await page.locator(`[data-section=${section}]`).click();
      const partFile=path.join(dir,`${id}-${slot}.glb`);
      const {data:part}=await takeDownload(page,`[data-export-part=${slot}]`,partFile);
      const isolated=jsonOf(part);
      assert.equal(isolated.asset.extras.source.model,upstream);
      assert.equal(!!isolated.skins?.length,slot==='garment');
      assert.ok(isolated.meshes.length>0&&isolated.meshes.length<manifest.meshes.length);
      await page.locator('body:not([aria-busy])').waitFor();
      await chooseFile(page,`[data-import=${slot}]`,partFile);
      await page.locator('body:not([aria-busy])').waitFor();
      const partMount=page.locator(`[data-mount=${mount}]`);
      assert.ok(await partMount.inputValue(),await page.locator('#toast').textContent());
      await partMount.selectOption('');
    }
    results.push({base:id,upstream,meshCount:manifest.meshes.length,bones:manifest.skins[0].joints.length,glbBytes:glb.length,vrmBytes:vrm.length,portrait:photo});
  }
  await page.goto(portablePage);
  await page.locator('html[data-ready="true"]').waitFor();
  const standaloneBody=published['models/Girush Young Warrior.glb'];
  const neutralFile=path.join(dir,'Girush Young Warrior.glb');
  const bodyManifest=jsonOf(Buffer.from(standaloneBody));
  assert.equal(bodyManifest.asset.extras.source.license,'CC0-1.0');
  assert.equal(bodyManifest.asset.extras.source.author,'Girush');
  await writeFile(neutralFile,standaloneBody);
  await chooseFile(page,'#import-character',neutralFile);
  await page.waitForFunction(()=>document.querySelector('#stage-name').textContent.startsWith('Girush Young Warrior'));
  await page.locator('body:not([aria-busy])').waitFor();
  assert.match(await page.locator('#geometry-info').innerText(),/65 bones/);
  assert.match(await page.locator('.fit-status').innerText(),/14 of 14 landmarks mapped from bones/);
  const neutral=await frameHash(page);
  await page.screenshot({path:path.join(dir,'girush-rest.png')});
  await setRange(page,'[data-trait=height]',.7);
  assert.notEqual(await frameHash(page),neutral);
  const adapted=await download('glb',path.join(dir,'girush-adapted.glb'));
  assert.equal(jsonOf(adapted).asset.extras.source.author,'Girush');
  const girushCheck=await validator.validateBytes(new Uint8Array(adapted),{maxIssues:0});
  assert.equal(girushCheck.issues.numErrors,0);
  assert.equal(girushCheck.issues.numWarnings,0,JSON.stringify(girushCheck.issues.messages.filter(i=>i.severity===1)));
  results.push({base:'Girush Young Warrior',inputBytes:standaloneBody.length,adaptedBytes:adapted.length,bones:bodyManifest.skins[0].joints.length});
  assert.deepEqual(pageErrors,[]);assert.deepEqual(externalRequests,[]);
  await writeFile(path.join(dir,'results.json'),JSON.stringify(results,null,2));
  console.log(JSON.stringify({dir,results},null,2));
} finally {await browser.close();}
