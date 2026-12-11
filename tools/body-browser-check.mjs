import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { unzipSync } from 'three/addons/libs/fflate.module.js';
import { Group, Mesh, MeshStandardMaterial, SphereGeometry } from 'three';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import validator from 'gltf-validator';
import { openSavedCast, openWorkspace, frameHash, setRange, takeDownload, root } from './mmd/browser-fixture.mjs';
import { readGlb } from '../src/import/glb.mjs';
import { BODY_DEFAULTS } from '../src/body/traits.mjs';

// Unrigged centimeter-scale A-pose with independent clothing and unfamiliar mesh names.
function mannequin() {
  const group=new Group();
  const material=new MeshStandardMaterial();material.name='linen';
  function oval(name,position,size,angle=0) {
    const mesh=new Mesh(new SphereGeometry(1,20,12),material);
    mesh.name=name;mesh.position.fromArray(position);mesh.scale.fromArray(size);mesh.rotation.z=angle;group.add(mesh);
  }
  oval('piece_1',[2,112,5],[17,28,10]);oval('piece_2',[2,150,5],[13,18,13]);
  for(const sign of [-1,1]){
    oval('sleeve'+sign,[2+sign*24,115,5],[6,20,6],sign*.5);
    oval('limb'+sign,[2+sign*40,87,5],[5,18,5],sign*.5);
    oval('long'+sign,[2+sign*9,65,5],[9,27,8]);
    oval('short'+sign,[2+sign*9,23,5],[7,23,7]);
  }
  group.updateMatrixWorld(true);
  return 'mtllib garment.mtl\n'+new OBJExporter().parse(group);
}

const {dir,editor,browser,page,pageErrors,externalRequests}=await openWorkspace('body-import-qa-');
async function chooseModels(paths) {
  const picker=page.waitForEvent('filechooser');
  await page.locator('#import-character').click();
  await (await picker).setFiles(paths);
  await page.waitForFunction(()=>!document.body.hasAttribute('aria-busy'));
}
async function selectCharacter(name){
  await page.getByRole('button',{name:'Select '+name,exact:true}).click();
}
async function download(format,filename) {
  await page.locator('#export-avatar').click();
  await page.locator(`input[name="export-format"][value="${format}"]`).check();
  return (await takeDownload(page,'#download-avatar',path.join(dir,filename))).data;
}
async function cast(file) {
  return JSON.parse((await takeDownload(page,'#save-project',file&&path.join(dir,file))).data);
}
const active=project=>project.characters.find(c=>c.id===project.activeId);
try {
  let url=editor;
  if(process.argv.includes('--portable')){
    const archive=unzipSync(await readFile(path.join(root,'output','AniCharacter Studio.zip')));
    const standalone=path.join(dir,'Portable.html');
    await writeFile(standalone,archive['AniCharacter.html']);url=pathToFileURL(standalone).href;
  }
  await page.goto(url);await page.locator('html[data-ready="true"]').waitFor();
  await openSavedCast(page);
  assert.ok(await page.locator('#problem').isHidden());
  const obj=path.join(dir,'No rig.obj'),mtl=path.join(dir,'garment.mtl');
  await writeFile(obj,mannequin());await writeFile(mtl,'newmtl linen\nKd 0.35 0.66 0.72\n');
  await chooseModels([obj,mtl]);
  assert.equal(await page.locator('#stage-name').innerText(),'No rig');
  assert.match(await page.locator('#geometry-info').innerText(),/Static mesh/);
  assert.equal(await page.locator('#inspector [data-trait]').count(),Object.keys(BODY_DEFAULTS).length);
  const neutral=await frameHash(page);
  await setRange(page,'[data-trait="height"]',.74);
  assert.notEqual(await frameHash(page),neutral,'Changing stature moves the rendered silhouette in the full-body view.');
  await setRange(page,'[data-trait="upperLegGirth"]',.8);
  await page.locator('#undo').click();assert.equal(await page.locator('[data-trait="upperLegGirth"]').inputValue(),'0.5');
  await page.locator('#redo').click();
  await page.locator('#toggle-fit').click();
  assert.ok(await page.locator('.fit-overlay').isVisible());
  await page.locator('#fit-point').selectOption('leftLowerArm');
  const y=page.locator('[data-fit-axis="1"]');
  const next=Number((Number(await y.inputValue())+.035).toFixed(3));
  await y.fill(String(next));await y.press('Enter');
  await page.locator('#camera-view').selectOption('side');
  const bounds=await page.locator('#view').boundingBox();
  await page.mouse.click(bounds.x+bounds.width*.52,bounds.y+bounds.height*.46);
  const fitted=active(await cast()).appearance.fitLandmarks.leftLowerArm;
  await page.locator('#fit-up').selectOption('Z');
  await page.locator('#fit-up').selectOption('Y');
  await page.locator('#fit-front').selectOption('Z');
  const restoredPoint=active(await cast()).appearance.fitLandmarks.leftLowerArm;
  assert.ok(restoredPoint.every((value,i)=>Math.abs(value-fitted[i])<.00001),'Axis changes must retain the original anatomical point.');
  await page.locator('#toggle-fit').click();
  const saved=await cast('Fitted.anichar'),edited=active(saved);
  assert.equal(edited.appearance.height,.74);assert.equal(edited.appearance.upperLegGirth,.8);
  assert.ok(edited.appearance.fitLandmarks.leftLowerArm.every(Number.isFinite));
  assert.equal(saved.parts.find(part=>part.id===edited.appearance.characterModel).sourceFormat,'obj');
  const output=await download('glb','No rig.glb');
  const {json}=readGlb(output);
  assert.equal(json.skins,undefined);
  assert.ok(json.materials.some(m=>m.name==='linen'));
  const report=await validator.validateBytes(new Uint8Array(output));assert.equal(report.issues.numErrors,0,JSON.stringify(report.issues.messages.slice(0,4)));
  await page.locator('#reset-body').click();assert.equal(await page.locator('[data-trait="height"]').inputValue(),'0.5');
  await page.locator('#project-file').setInputFiles(path.join(dir,'Fitted.anichar'));
  await page.waitForFunction(()=>!document.body.hasAttribute('aria-busy')&&document.querySelector('[data-trait=height]')?.value==='0.74');
  await page.reload();await page.locator('html[data-ready="true"]').waitFor();
  assert.equal(await page.locator('#stage-name').innerText(),'No rig');
  assert.ok(await page.locator('[data-frame="full"]').getAttribute('aria-pressed')==='true');
  assert.deepEqual(active(await cast()).appearance,edited.appearance);
  console.log('OBJ + MTL picker, visible stature, independent thigh girth, landmark placement, undo, project reopening, autosave and GLB export passed.');

  await selectCharacter('Mira');await page.locator('[data-section="face"]').click();
  const vrm=await download('vrm','Rigged source.vrm');
  await chooseModels([path.join(dir,'Rigged source.vrm')]);
  assert.match(await page.locator('.fit-status').innerText(),/14 of 14/);
  await page.locator('#body-preset').selectOption({label:'Athletic'});
  const modified=await download('vrm','Rigged edit.vrm');
  const before=readGlb(vrm).json,after=readGlb(modified).json;
  assert.deepEqual(after.extensions.VRMC_vrm,before.extensions.VRMC_vrm);
  assert.equal(after.nodes.length,before.nodes.length);
  assert.ok(after.accessors.length>before.accessors.length);
  const rigReport=await validator.validateBytes(new Uint8Array(modified));assert.equal(rigReport.issues.numErrors,0,JSON.stringify(rigReport.issues.messages.slice(0,4)));
  console.log('VRM picker mapped 14 rig landmarks and preserved the source humanoid, expressions and declaration on export.');

  const modelFolder=path.join(dir,'Library');
  for(const [variant,color] of [['A','0.8 0.1 0.1'],['B','0.1 0.7 0.2']]){
    const folder=path.join(modelFolder,variant);
    await mkdir(path.join(folder,'materials'),{recursive:true});
    await writeFile(path.join(folder,'Figure '+variant+'.obj'),mannequin().replace('mtllib garment.mtl','mtllib materials/garment.mtl'));
    await writeFile(path.join(folder,'materials','garment.mtl'),'newmtl linen\nKd '+color+'\n');
  }
  const folderPicker=page.waitForEvent('filechooser');await page.locator('#import-model-folder').click();
  await (await folderPicker).setFiles(modelFolder);
  const choice=page.locator('#folder-model-choice');
  assert.equal(await choice.locator('option').count(),2);
  const correct=await choice.locator('option').evaluateAll(options=>options.find(o=>o.textContent.endsWith('/B/Figure B.obj')).value);
  await choice.selectOption(correct);await page.locator('#use-folder-model').click();
  await page.waitForFunction(()=>!document.body.hasAttribute('aria-busy')&&document.querySelector('#stage-name').textContent==='Figure B');
  const folderOutput=readGlb(await download('glb','Folder.glb')).json;
  const color=folderOutput.materials.find(m=>m.name==='linen').pbrMetallicRoughness.baseColorFactor;
  assert.ok(color[1]>color[0]*2);
  console.log('Directory picker retained nested material paths and selected the requested model from two variants.');

  const packed=await readFile(path.join(root,'assets/open/base-pack.js'),'utf8');
  const artist=JSON.parse(packed.slice(packed.indexOf('=')+1).trim().replace(/;$/,''));
  const artistFile=path.join(dir,'Artist model.glb');await writeFile(artistFile,Buffer.from(artist.data,'base64'));
  await chooseModels([artistFile]);
  assert.equal(await page.locator('#stage-name').innerText(),'Artist model');
  await page.locator('#camera-view').selectOption('front');
  await page.screenshot({path:path.join(dir,'source.png')});
  await page.locator('#body-preset').selectOption({label:'Stocky'});
  await page.screenshot({path:path.join(dir,'stocky.png')});
  await page.locator('#toggle-fit').click();await page.screenshot({path:path.join(dir,'fit.png')});
  console.log('Imported production mesh and fit overlay rendered. Evidence at '+dir);
  assert.deepEqual(pageErrors,[]);assert.deepEqual(externalRequests,[]);
} finally { await browser.close(); }
