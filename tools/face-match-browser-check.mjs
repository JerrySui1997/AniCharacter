import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {frameHash,openWorkspace,setRange,takeDownload} from './mmd/browser-fixture.mjs';
import {readGlb} from '../src/import/glb.mjs';

const {browser,page,editor,pageErrors,externalRequests}=await openWorkspace('face-match-');
try {
  await page.goto(editor);
  await page.locator('html[data-ready=true]').waitFor();
  await page.locator('#create-character').click();
  await page.locator('#create-dialog').getByRole('button',{name:'Create character',exact:true}).click();
  await page.locator('[data-section=face]').click();
  const sheet=await readFile(new URL('../assets/local/morph-sources/neutral-faces.png',import.meta.url));
  const pictures=await page.evaluate(async base64=>{
    const img=new Image();img.src='data:image/png;base64,'+base64;await img.decode();
    return [525,770].map(x=>{
      const c=document.createElement('canvas');c.width=245;c.height=250;
      c.getContext('2d').drawImage(img,x,360,245,250,0,0,245,250);
      return c.toDataURL().split(',')[1];
    });
  },sheet.toString('base64'));
  const [front,quarter]=pictures.map((data,i)=>({
    name:['front.png','quarter.png'][i],mimeType:'image/png',buffer:Buffer.from(data,'base64')
  }));
  if(process.env.FACE_REFERENCE) {
    front.buffer=await readFile(process.env.FACE_REFERENCE);
    front.name='Forklight.png';
  }
  const apply=page.locator('#match-apply'), compare=page.locator('#match-compare');
  const canvas=page.locator('#match-canvas'), points=page.locator('#match-point');
  const symmetry=page.locator('#match-symmetry'), sculptView=page.locator('#match-sculpt-view');
  const handle=label=>page.getByRole('button',{name:'Sculpt '+label,exact:true});
  const settle=()=>page.locator('#match-apply:enabled').waitFor();
  async function openWithFront() {
    await page.locator('#match-face').click();
    await page.locator('#match-workspace:visible').waitFor();
    assert.equal(await page.locator('dialog[open]').count(),0);
    assert.match(await page.locator('#match-apply-reason').textContent(),/Add a picture/);
    await page.locator('#match-files').setInputFiles(front);
    await page.locator('#match-tools').waitFor();
    await page.locator('#match-files:enabled').waitFor();
    assert.match(await page.locator('#match-landmark-source').textContent(),/anime landmarks suggested/);
    await compare.waitFor();
    await settle();
    assert.equal(await page.locator('#match-picture option').count(),1,'A single image enables Apply');
    const stage=await page.locator('#stage').boundingBox(), editor=await page.locator('#match-workspace').boundingBox();
    assert.ok(stage.x+stage.width<=editor.x+1,'Character and landmarks should be side by side');
  }
  async function dragHandle(label,dx,dy,whileDragging) {
    const marker=handle(label);
    await marker.waitFor();
    const position=await marker.boundingBox(),x=position.x+position.width/2,y=position.y+position.height/2;
    await page.mouse.move(x,y);
    await page.mouse.down();
    assert.notEqual(await marker.getAttribute('data-dragging'),null,`${label} begins a camera-space drag`);
    const beforeDrag=whileDragging?await frameHash(page):null;
    await page.mouse.move(x+dx,y+dy,{steps:4});
    if(whileDragging)await whileDragging(beforeDrag);
    await page.mouse.up();
  }
  const dials=()=>page.locator('[data-face-feature]').evaluateAll(inputs=>Object.fromEntries(inputs.map(i=>[i.dataset.faceFeature,Number(i.value)])));
  const before=await dials();
  await openWithFront();
  await compare.check();
  const starting=await frameHash(page);
  await compare.uncheck();
  assert.notEqual(await frameHash(page),starting,'One picture must already deform the 3D character');
  if(process.env.FACE_SCREENSHOT)await page.locator('main').screenshot({path:process.env.FACE_SCREENSHOT+' - picture.png'});
  await page.locator('#match-files').setInputFiles({...front,name:'duplicate.png'});
  await page.locator('#match-files:enabled').waitFor();
  assert.equal(await page.locator('#match-picture option').count(),1,'A duplicate must not count as a separate view');
  await page.keyboard.press('Escape');
  assert.deepEqual(await dials(),before);

  await openWithFront();
  const fittedFront=await frameHash(page);
  await page.locator('#match-mode-sculpt').click();
  assert.equal(await frameHash(page),fittedFront,'Sculpt opens on the fitted character');
  assert.ok(await symmetry.isChecked());
  await sculptView.selectOption('right');
  await handle('Right brow').waitFor({state:'hidden'});
  await dragHandle('Nose tip',10,0,async beforeDrag=>{
    assert.notEqual(await frameHash(page),beforeDrag,'Character must update before the pointer is released');
  });
  await dragHandle('Chin',3,8);
  if(process.env.FACE_SCREENSHOT)await page.locator('main').screenshot({path:process.env.FACE_SCREENSHOT+' - profile sculpt.png'});
  await sculptView.selectOption('front');
  const brows=async()=>{
    await frameHash(page);
    return Promise.all(['Left brow','Right brow'].map(async label=>(await handle(label).boundingBox()).y));
  };
  const originalBrows=await brows();
  // Lower the brow if the reference fit already put the shared height at its upper bound.
  await dragHandle('Left brow',0,6);
  let mirrored=await brows();
  if(Math.abs(mirrored[0]-originalBrows[0])<.5){
    await dragHandle('Left brow',0,-6);mirrored=await brows();
  }
  const movement=mirrored[0]-originalBrows[0];
  assert.ok(Math.abs(movement)>.5&&Math.abs(mirrored[1]-originalBrows[1])>.5,'Symmetric brow drag moves both brow handles');
  await symmetry.uncheck();
  await dragHandle('Left brow',0,Math.sign(movement)*-3);
  const asymmetric=await brows();
  assert.ok(Math.abs(asymmetric[0]-mirrored[0])>.5,'One-sided drag moves the grabbed brow');
  assert.ok(Math.abs(asymmetric[1]-mirrored[1])<.1,'One-sided drag holds the opposite brow');
  await symmetry.check();
  assert.deepEqual(await brows(),asymmetric,'Turning symmetry back on leaves the current shape in place');
  if(process.env.FACE_SCREENSHOT)await page.locator('main').screenshot({path:process.env.FACE_SCREENSHOT+' - front sculpt.png'});
  await page.locator('#match-mode-match').click();
  await points.selectOption({label:'Nose tip'});
  await canvas.press('Shift+ArrowDown');
  await settle();
  await page.locator('#match-files').setInputFiles(quarter);
  await page.locator('#match-picture option').nth(1).waitFor({state:'attached'});
  await page.locator('#match-files:enabled').waitFor();
  await page.locator('#match-view').selectOption('quarterLeft');
  await setRange(page,'#match-yaw',-30);
  await settle();
  await apply.click();
  const after=await dials();assert.notDeepEqual(after,before);
  await page.locator('#undo').click();assert.deepEqual(await dials(),before);
  await page.locator('#redo').click();assert.deepEqual(await dials(),after);
  const project=await takeDownload(page,'#save-project');
  const saved=JSON.parse(project.data.toString('utf8'));
  const settings=saved.characters[0].appearance.faceFeatures;
  const {identityWeights:identity,faceAsymmetry}=saved.characters[0].appearance;
  assert.ok(Object.keys(settings).length);
  assert.ok(Math.abs(faceAsymmetry.browHeight)>.01,'Refitting retains the independent brow adjustment');
  await page.locator('#export-avatar').click();
  await page.locator('[name=export-format][value=recipe]').check();
  const recipe=await takeDownload(page,'#download-avatar');
  assert.deepEqual(JSON.parse(recipe.data).appearance.faceAsymmetry,faceAsymmetry);
  await page.locator('#export-avatar').click();
  await page.locator('[name=export-format][value=glb]').check();
  const glb=await takeDownload(page,'#download-avatar');
  const {json}=readGlb(glb.data);
  const head=json.nodes.find(n=>n.name===json.asset.extras.aniStandard.headNode);
  const names=json.meshes[head.mesh].extras.targetNames;
  for(const [key,value] of Object.entries(settings))assert.equal(head.weights[names.indexOf('Feature/'+key)],value);
  for(const [key,value] of Object.entries(identity))assert.equal(head.weights[names.indexOf('Identity/'+key)],value);
  for(const [key,value] of Object.entries(faceAsymmetry))assert.equal(head.weights[names.indexOf('FaceSide/'+key)],value);
  await page.locator('#match-face').click();
  await page.locator('#match-files').setInputFiles(quarter);
  await settle();
  await page.locator('#match-mode-sculpt').click();
  await dragHandle('Chin',0,-6);
  await page.setViewportSize({width:500,height:850});
  await canvas.scrollIntoViewIfNeeded();
  const mobileStage=await page.locator('#stage').boundingBox();
  assert.ok(mobileStage.y>=-1&&mobileStage.y+mobileStage.height<850,'Character stays visible above the landmark editor on narrow screens');
  await page.locator('#match-cancel').click();
  assert.deepEqual(await dials(),after);
  await page.setViewportSize({width:1440,height:1000});
  await page.locator('#project-file').setInputFiles({name:'Sculpt check.anichar',mimeType:'application/json',buffer:project.data});
  await page.waitForFunction(()=>document.querySelector('#toast')?.textContent==='Opened Sculpt check.anichar.');
  assert.deepEqual(JSON.parse((await takeDownload(page,'#save-project')).data).characters[0].appearance.faceAsymmetry,faceAsymmetry);
  await page.locator('#project-file').setInputFiles({name:'Sculpt check.anirecipe',mimeType:'application/json',buffer:recipe.data});
  await page.waitForFunction(()=>document.querySelector('#toast')?.textContent?.startsWith('Added '));
  const reopened=JSON.parse((await takeDownload(page,'#save-project')).data);
  assert.deepEqual(reopened.characters.find(character=>character.id===reopened.activeId).appearance.faceAsymmetry,faceAsymmetry);
  const validator=await import('gltf-validator');
  const validation=await validator.validateBytes(glb.data);
  assert.equal(validation.issues.numErrors,0,JSON.stringify(validation.issues.messages.filter(item=>item.severity===0)));
  await page.locator('#character-files').setInputFiles({name:'Sculpted face.glb',mimeType:'model/gltf-binary',buffer:glb.data});
  await page.waitForFunction(()=>document.querySelector('#toast')?.textContent?.includes('Sculpted face'));
  await page.locator('body:not([aria-busy])').waitFor();
  const imported=JSON.parse((await takeDownload(page,'#save-project')).data);
  assert.deepEqual(imported.characters.find(character=>character.id===imported.activeId).appearance.faceAsymmetry,faceAsymmetry);
  await page.locator('[data-section=face]').click();
  await page.locator('#match-face').click();
  await page.locator('#match-mode-sculpt').click();
  await symmetry.uncheck();
  for(let i=0;i<3;i++)await handle('Left upper lid').press('Shift+ArrowDown');
  for(let i=0;i<3;i++)await handle('Left mouth corner').press('Shift+ArrowUp');
  await apply.click();
  const stressed=JSON.parse((await takeDownload(page,'#save-project')).data);
  const stressedFace=stressed.characters.find(character=>character.id===stressed.activeId).appearance.faceAsymmetry;
  assert.ok(Math.abs(stressedFace.eyeOpening??0)>.25,'Stress the left lid before checking the blink');
  assert.ok(Math.abs(stressedFace.mouthCorners??0)>.25,'Stress the left mouth corner before checking the open mouth');
  await page.locator('[data-section=pose]').click();
  await page.locator('[data-frame=portrait]').click();
  const rest=await frameHash(page);
  for(const [expression,label] of [['blink','full blink'],['aa','open mouth']]) {
    await setRange(page,`[data-expression=${expression}]`,1);
    assert.notEqual(await frameHash(page),rest,`The ${label} remains animated after a strong asymmetric sculpt`);
    if(process.env.FACE_SCREENSHOT)await page.locator('#view').screenshot({path:process.env.FACE_SCREENSHOT+' - '+label+'.png'});
    await setRange(page,`[data-expression=${expression}]`,0);
  }
  assert.deepEqual(pageErrors,[]);assert.deepEqual(externalRequests,[]);
  console.log('Offline front-only fit, live profile sculpt, symmetry, refit, responsive layout, history, cast and recipe reopen, GLB validation and reimport, and expression renders verified.');
} finally {await browser.close();}

