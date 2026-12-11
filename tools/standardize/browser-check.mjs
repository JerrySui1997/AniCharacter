import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import validator from 'gltf-validator';
import { readGlb } from '../../src/import/glb.mjs';
import { openWorkspace, frameHash, root, setRange, takeDownload } from '../mmd/browser-fixture.mjs';

const {dir,editor,page,browser,pageErrors,externalRequests}=await openWorkspace('standard-character-');
const names=['Kestern','Mishu','Cyber Girl','Audrey','Eri','Kuchencier','Lan','Telimia'];
const warnings=[];
page.on('console',message=>{if(message.type()==='error') warnings.push(message.text().slice(0,400));});
page.setDefaultTimeout(60000);
const section=id=>page.locator('[data-section="'+id+'"]').click();
const weight=name=>'[data-identity-weight="'+name+'"]';
const endpoint=name=>page.locator('[data-standard-identity="'+name+'"]').click();
const idle=()=>page.locator('body:not([aria-busy])').waitFor();
const image=name=>page.locator('#view').screenshot({path:path.join(dir,name+'.png')});
// The bald carrier's orange iris pigment is isolated from its skin, lashes and neutral backdrop.
// Counting visible pigment catches eyelash-only motion that an ordinary frame hash would accept.
async function visibleIrisPixels() {
  return page.locator('#view').evaluate(async canvas=>{
    await new Promise(requestAnimationFrame);
    const sample=document.createElement('canvas');
    sample.width=canvas.width;sample.height=canvas.height;
    const context=sample.getContext('2d');
    context.drawImage(canvas,0,0);
    const width=Math.floor(sample.width*.38);
    const data=context.getImageData(Math.floor((sample.width-width)/2),Math.floor(sample.height*.30),
      width,Math.floor(sample.height*.37)).data;
    const eyes=[0,0];
    for(let i=0;i<data.length;i+=4) {
      const [r,g,b]=[data[i],data[i+1],data[i+2]];
      if(data[i+3]>200 && r>125 && r-g>52 && g-b>24) eyes[(i/4)%width<width/2?0:1]++;
    }
    return eyes;
  });
}
function checkBlink(name, open, half, closed) {
  for (let side=0; side<2; side++) {
    const counts=[open[side],half[side],closed[side]];
    assert.ok(open[side]>50 && half[side]>closed[side] && half[side]<open[side] && closed[side]<open[side]*.1,
      name+' eye '+(side+1)+' must progressively cover its iris: '+counts.join(', '));
  }
}
const blinkEvidence={};
async function style(value) {
  await section('hair');
  await page.locator('[data-standard-hair="'+value+'"]').click();
}
const selectedStyle=()=>page.locator('[data-standard-hair][aria-pressed=true]').getAttribute('data-standard-hair');
async function exported(format) {
  await page.locator('#export-avatar').click();
  await page.locator('[name=export-format][value="'+format+'"]').check();
  const item=await takeDownload(page,'#download-avatar',path.join(dir,'sample.'+format));
  await idle();
  return item.data;
}
async function reopen(file,selector) {
  await page.locator(selector).setInputFiles(file);
  await idle();
}
try {
  await page.goto(new URL('#body', editor).href);
  await page.locator('html[data-ready=true]').waitFor();
  assert.equal(await page.locator('[data-frame=full].chosen').count(),1,'A fresh cast must open in full-body framing.');
  await section('hair');
  assert.equal(await selectedStyle(),'None','A fresh modeling base should expose the neck and shoulders.');
  await idle();
  await section('face');
  await page.locator('[data-frame=portrait]').click();
  assert.equal(await page.locator(weight('Telimia')).inputValue(),'0.35');
  assert.equal(await page.locator(weight('Kuchencier')).inputValue(),'0.35');
  assert.equal(await page.locator('[data-identity-residual]').textContent(),'30%');
  assert.equal(await page.locator('[data-standard-identity]').count(),8);
  await frameHash(page);
  await page.screenshot({path:path.join(dir,'editor.png')});
  await image('mixed');
  const styles=new Set();
  for(const choice of ['Glacier High Ponytail','Silver Sweep Bob','Raven Wave Crop','Pearl Feather Bob','None']) {
    await style(choice);
    styles.add(await frameHash(page));
    await image('hair-'+choice);
  }
  assert.equal(styles.size,5,'Each hairstyle including bare head must render differently.');
  await section('body');
  await page.locator('[data-frame=full]').click();
  const turns=new Set();
  for (const angle of ['front','side','back']) {
    await page.selectOption('#camera-view',angle);
    turns.add(await frameHash(page));
    await image('unclothed-'+angle);
  }
  assert.equal(turns.size,3);
  await page.selectOption('#camera-view','front');
  const bodyNeutral=await frameHash(page);
  await page.selectOption('#body-preset','Athletic');
  assert.notEqual(await frameHash(page),bodyNeutral,'Body presets must move the unclothed carrier.');
  await page.locator('#reset-body').click();
  assert.equal(await frameHash(page),bodyNeutral,'Neutral proportions must restore the original skin surface.');
  await page.locator('[data-frame=portrait]').click();
  await section('face');
  const shapes=new Set();
  for(const name of names) {
    await endpoint(name);
    shapes.add(await frameHash(page));
    await image('face-'+name);
    const open=await visibleIrisPixels();
    await section('pose');
    await setRange(page,'[data-expression=blink]',.5);
    await frameHash(page);
    const half=await visibleIrisPixels();
    await setRange(page,'[data-expression=blink]',1);
    await frameHash(page);
    const closed=await visibleIrisPixels();
    blinkEvidence[name]={open,half,closed};
    checkBlink(name,open,half,closed);
    await setRange(page,'[data-expression=blink]',0);
    await section('face');
  }
  assert.equal(shapes.size,8,'Each identity must produce a different front view.');
  await endpoint('Kestern');
  await setRange(page,weight('Mishu'),.30);
  await setRange(page,weight('Audrey'),.45);
  await setRange(page,weight('Telimia'),.15);
  assert.equal(await page.locator('[data-identity-residual]').textContent(),'10%');
  await page.locator('#undo').click();
  assert.equal(Number(await page.locator(weight('Telimia')).inputValue()),0);
  await page.locator('#redo').click();
  assert.equal(Number(await page.locator(weight('Telimia')).inputValue()),.15);
  await section('pose');
  const neutral=await frameHash(page);
  const mixedOpen=await visibleIrisPixels();
  await setRange(page,'[data-expression=blink]',.5);
  await frameHash(page);
  const mixedHalf=await visibleIrisPixels();
  await image('expression-half-blink');
  for(const expression of ['blink','aa','happy']) {
    const selector='[data-expression="'+expression+'"]';
    await setRange(page,selector,1);
    assert.notEqual(await frameHash(page),neutral,expression+' must change the blended geometry on screen.');
    if(expression==='blink') {
      const closed=await visibleIrisPixels();
      blinkEvidence.mixed={open:mixedOpen,half:mixedHalf,closed};
      checkBlink('Mixed face',mixedOpen,mixedHalf,closed);
    }
    await image('expression-'+expression);
    await setRange(page,selector,0);
  }
  await style('Raven Wave Crop');
  const projectPath=path.join(dir,'sample.anichar');
  const cast=JSON.parse((await takeDownload(page,'#save-project',projectPath)).data);
  const appearance=cast.characters.find(c=>c.id===cast.activeId).appearance;
  assert.equal(appearance.standardHair,'Raven Wave Crop');
  assert.equal(appearance.identityWeights.Audrey,.45);
  const recipe=JSON.parse(await exported('recipe'));
  assert.deepEqual(recipe.appearance.identityWeights,appearance.identityWeights);
  assert.equal(recipe.appearance.standardHair,appearance.standardHair);
  assert.ok(recipe.parts.every(p=>p.sha256 && !p.data));
  const bytes=await exported('glb');
  const {json}=readGlb(bytes);
  assert.ok(json.asset.extras.aniBody,'The GLB export must include the fitted body source.');
  assert.ok(!json.nodes.some(n=>n.mesh!==undefined && /^(cloth|shoe|boot|underwear)/i.test(n.name)),
    'The unclothed carrier export must exclude authored garment meshes.');
  assert.equal(json.asset.extras.aniStandard.hair.selected,'Raven Wave Crop');
  const head=json.nodes.find(n=>n.name===json.asset.extras.aniStandard.headNode);
  const keys=json.meshes[head.mesh].extras.targetNames;
  for(const name of names.slice(1)) assert.ok(Math.abs((appearance.identityWeights[name]??0)-head.weights[keys.indexOf('Identity/'+name)])<1e-6);
  const hidden=json.asset.extras.aniStandard.hair.hiddenMaterial;
  for(const primitive of json.meshes.flatMap(m=>m.primitives).filter(p=>p.extras?.aniHair)) {
    assert.equal(primitive.material,primitive.extras.aniHair.style==='Raven Wave Crop'?primitive.extras.aniHair.material:hidden);
  }
  const validated=await validator.validateBytes(bytes,{maxIssues:100});
  assert.equal(validated.issues.numErrors,0,JSON.stringify(validated.issues.messages.slice(0,4)));
  await reopen(projectPath,'#project-file');
  await section('face');
  assert.equal(Number(await page.locator(weight('Audrey')).inputValue()),.45);
  await reopen(path.join(dir,'sample.glb'),'#character-files');
  await page.waitForFunction(()=>document.querySelector('#stage-name').textContent==='sample');
  await section('face');
  assert.equal(Number(await page.locator(weight('Mishu')).inputValue()),.3);
  await section('hair');
  assert.equal(await selectedStyle(),'Raven Wave Crop');
  await reopen(path.join(root,'assets/local/standardized/All eight faces.anirecipe'),'#project-file');
  await page.waitForFunction(()=>document.querySelector('#stage-name').textContent==='All eight faces');
  await section('face');
  await page.locator('[data-frame=portrait]').click();
  for(const name of names.slice(1)) assert.ok(Number(await page.locator(weight(name)).inputValue())>0);
  assert.equal(await page.locator('[data-identity-residual]').textContent(),'13%');
  await page.locator('#toast').waitFor({state:'hidden'});
  await page.screenshot({path:path.join(dir,'all-eight-editor.png')});
  await image('all-eight-front');
  await page.selectOption('#camera-view','threeQuarter');
  await frameHash(page);
  await image('all-eight-three-quarter');
  await page.selectOption('#camera-view','side');
  await frameHash(page);
  await image('all-eight-profile');
  const previewUrl=process.argv[2] ?? editor;
  const exampleContext=await browser.newContext({offline:previewUrl.startsWith('file:'),viewport:{width:1440,height:1000}});
  const examplePage=await exampleContext.newPage();
  examplePage.setDefaultTimeout(60000);
  examplePage.on('pageerror',error=>pageErrors.push(error.message));
  await examplePage.goto(previewUrl+'#all-eight');
  await examplePage.locator('html[data-ready=true]').waitFor();
  assert.equal(await examplePage.locator('#stage-name').textContent(),'All eight faces');
  const rosterCount=await examplePage.locator('[data-person]').count();
  assert.equal(await examplePage.locator('[data-identity-weight]').count(),7);
  await examplePage.locator('#toast').waitFor({state:'hidden'});
  await examplePage.waitForFunction(()=>document.querySelector('#save-status').textContent==='Saved locally');
  await examplePage.screenshot({path:path.join(dir,'example-delivery.png')});
  await examplePage.reload();
  await examplePage.locator('html[data-ready=true]').waitFor();
  assert.equal(await examplePage.locator('#stage-name').textContent(),'All eight faces');
  assert.equal(await examplePage.locator('[data-person]').count(),rosterCount,'Opening the same example again preserves its cast member.');
  await examplePage.goto(previewUrl+'#body');
  await examplePage.locator('[data-frame=full].chosen').waitFor();
  await examplePage.locator('body:not([aria-busy])').waitFor();
  assert.equal(await examplePage.locator('#stage-name').textContent(),'Fixed body');
  const bodyRosterCount=await examplePage.locator('[data-person]').count();
  await examplePage.getByText('Saved locally', { exact: true }).waitFor();
  await examplePage.reload();
  await examplePage.locator('html[data-ready=true]').waitFor();
  assert.equal(await examplePage.locator('[data-person]').count(),bodyRosterCount,'The body link reuses its cast member on reload.');
  await examplePage.screenshot({path:path.join(dir,'body-delivery.png')});
  await exampleContext.close();
  assert.deepEqual(pageErrors,[]);
  assert.deepEqual(externalRequests,[]);
  const audit={path:dir,frontViews:shapes.size,hairViews:styles.size,expressionSamples:3,blinkEvidence,
    exampleLink:previewUrl+'#all-eight',exampleRoster:rosterCount,exportBytes:bytes.length,
    gltfErrors:validated.issues.numErrors,gltfWarnings:validated.issues.numWarnings,pageErrors,consoleErrors:warnings};
  await writeFile(path.join(dir,'result.json'),JSON.stringify(audit,null,2));
  console.log(JSON.stringify(audit));
} catch(error) {
  await page.screenshot({path:path.join(dir,'failure.png')}).catch(()=>{});
  console.error('Studio check in '+dir,await page.locator('#toast').textContent().catch(()=>''),pageErrors,warnings);
  throw error;
} finally {
  await browser.close();
}
