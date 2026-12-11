import assert from 'node:assert/strict';
import {openWorkspace} from './mmd/browser-fixture.mjs';
import {encodeRgbaPng} from '../src/face/eye-paint.mjs';
const {browser,page,editor,pageErrors}=await openWorkspace('eye-presets-');
try {
  await page.goto(editor);
  await page.locator('html[data-ready=true]').waitFor();
  await page.locator('#create-character').click();
  await page.locator('#create-dialog').getByRole('button',{name:'Create character',exact:true}).click();
  await page.locator('[data-section=face]').click();
  const pixels=new Uint8Array(64*64*4);
  for(let i=0;i<pixels.length;i+=4){
    const r=Math.hypot(i/4%64-32,Math.floor(i/256)-32);
    pixels.set(r<10?[12,17,20,255]:r<25?[50,150,180,255]:[40,62,70,255],i);
  }
  for(const kind of ['iris','brow','lash']){
    const open=page.locator('#sample-eye-preset');
    if(!await open.isVisible())await page.getByText('Eye preset library',{exact:true}).click();
    await open.click();
    await page.locator('#paint-sample-kind').selectOption(kind);
    await page.locator('#paint-sample-file').setInputFiles({name:kind+'.png',mimeType:'image/png',buffer:Buffer.from(encodeRgbaPng(pixels,64))});
    const image=page.locator('#paint-sample-image');
    await image.waitFor({state:'visible'});
    await image.click({position:{x:1,y:1}});
    await image.click({position:{x:62,y:62}});
    await page.locator('#paint-sample-apply').click();
    assert.equal(await page.locator('#paint-sample-dialog').isVisible(),false);
  }
  await page.reload();
  await page.locator('html[data-ready=true]').waitFor();
  await page.locator('[data-section=face]').click();
  if(!await page.locator('#eye-preset').isVisible())await page.getByText('Eye preset library',{exact:true}).click();
  assert.equal(await page.locator('#eye-preset option').count(),5);
  await page.locator('#eye-preset').selectOption('1');
  assert.equal(await page.locator('[data-face-paint=irisColor]').inputValue(),'#3296b4');
  assert.deepEqual(pageErrors,[]);
  console.log('Sampled three features and reapplied the iris after reload.');
} finally {await browser.close();}
