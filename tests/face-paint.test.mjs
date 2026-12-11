import test from 'node:test';
import assert from 'node:assert/strict';
import { readFacePaint, paintDefaults } from '../src/face/paint-controls.mjs';
import { makeEyePixels, encodeRgbaPng } from '../src/face/eye-paint.mjs';
import { paintFacePixels } from '../src/face/complexion.mjs';

test('paint defaults are opt-in and shape controls are validated',()=>{
  assert.deepEqual(readFacePaint(),{});
  assert.deepEqual(readFacePaint({irisShape:'star',irisColor:'#3F665A'}),{irisShape:'star',irisColor:'#3f665a'});
  assert.throws(()=>readFacePaint({pupilShape:'unknown'}));
  assert.throws(()=>readFacePaint({pupilSize:20}));
});

test('procedural pupils and iris silhouettes change the baked pixels',()=>{
  const round=makeEyePixels(paintDefaults,96);
  const slit=makeEyePixels({...paintDefaults,pupilShape:'cat'},96);
  const star=makeEyePixels({...paintDefaults,irisShape:'star'},96);
  assert.notDeepEqual(round,slit);
  assert.notDeepEqual(round,star);
  const at=(pixels,x,y)=>Array.from(pixels.slice((y*96+x)*4,(y*96+x)*4+4));
  assert.deepEqual(at(round,0,0),[0,0,0,0]);
  assert.equal(at(round,48,48)[3],255);
  assert.deepEqual(at(round,48,48),at(slit,48,48));
  assert.notDeepEqual(at(round,58,48),at(slit,58,48));
  assert.deepEqual(Array.from(encodeRgbaPng(star,96).subarray(0,8)),[137,80,78,71,13,10,26,10]);
});

test('complexion preserves eye whites and mouth islands while permitting a separate sclera color',()=>{
  const size=100, source=new Uint8Array(size*size*4).fill(246);
  const at=(pixels,x,y)=>Array.from(pixels.slice((y*size+x)*4,(y*size+x)*4+3));
  const tan=paintFacePixels(source,size,size,{skinTone:'#b88163'});
  assert.notDeepEqual(at(tan,50,50),at(source,50,50));
  assert.deepEqual(at(tan,23,85),[246,246,246]);
  assert.deepEqual(at(tan,26,4),[246,246,246]);
  const eye=paintFacePixels(source,size,size,{skinTone:'#b88163',scleraColor:'#f4e8da'});
  assert.deepEqual(at(eye,23,85),[244,232,218]);
  assert.deepEqual(at(eye,50,50),at(tan,50,50));
});

