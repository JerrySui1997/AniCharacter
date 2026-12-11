import assert from 'node:assert/strict';
import path from 'node:path';
import {openSavedCast,openWorkspace,takeDownload,chooseFile} from './mmd/browser-fixture.mjs';
const {dir,page,browser,editor,pageErrors}=await openWorkspace('hiyori-part-');
try {
 await page.goto(editor);await page.locator('html[data-ready="true"]').waitFor();
 await openSavedCast(page,'hiyori-v1');
 await page.locator('[data-section=wardrobe]').click();
 assert.match(await page.locator('#inspector').innerText(),/original outfit/i);
 await page.locator('[data-section=hair]').click();
 const file=path.join(dir,'Hiyori hair.glb');
 await takeDownload(page,'[data-export-part=hair]',file);
 await page.locator('body:not([aria-busy])').waitFor();
 await chooseFile(page,'[data-import=hair]',file);
 await page.waitForFunction(()=>document.querySelector('[data-mount=customHair]')?.selectedOptions[0]?.textContent==='Hiyori hair');
 assert.deepEqual(pageErrors,[]);
 console.log('Reopened the archived Hiyori cast and verified its hair round trip.');
 console.log('evidence',dir);
}catch(e){console.log("ERR",e.message,"PAGE",pageErrors,"TOAST",await page.locator("#toast").textContent());throw e}finally{await browser.close()}




