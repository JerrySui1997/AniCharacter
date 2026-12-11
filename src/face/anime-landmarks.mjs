const inputSize = 256;
const heatmapSize = 64;
const landmarkCount = 28;
const flipOrder = [4,3,2,1,0,10,9,8,7,6,5,19,18,17,22,21,20,13,12,11,16,15,14,23,26,25,24,27];
const mean = [.485,.456,.406];
const deviation = [.229,.224,.225];

let detector;

function loadPack() {
  return new Promise((resolve,reject)=>{
    const script = document.createElement('script');
    script.src = new URL('assets/local/anime-landmarks.js', document.baseURI);
    script.onload = () => {
      script.remove();
      const pack = globalThis.AniCharacterLandmarkPack;
      delete globalThis.AniCharacterLandmarkPack;
      if (pack && globalThis.ort) resolve(pack);
      else reject(new Error('The anime landmark pack is incomplete.'));
    };
    script.onerror = () => {
      script.remove();
      reject(new Error('Could not load the local anime landmark pack.'));
    };
    document.head.append(script);
  });
}

async function createDetector() {
  const pack = await loadPack();
  const { env, InferenceSession, Tensor } = globalThis.ort;
  const bytes = encoded => typeof Uint8Array.fromBase64 === 'function'
    ? Uint8Array.fromBase64(encoded) : Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
  // Emscripten resolves its default WASM filename even when given the bytes.
  // A blob URL has no directory, so use the editor's base for that calculation.
  const moduleBase=`import.meta.url = ${JSON.stringify(document.baseURI)};\n`;
  const moduleUrl = URL.createObjectURL(new Blob([moduleBase,pack.module],{type:'text/javascript'}));
  try {
    env.wasm.numThreads = 1;
    env.wasm.wasmPaths = {mjs:moduleUrl};
    env.wasm.wasmBinary = bytes(pack.wasm).buffer;
    const session = await InferenceSession.create(bytes(pack.model),{executionProviders:['wasm']});
    return {session,Tensor};
  } finally {
    URL.revokeObjectURL(moduleUrl);
  }
}

function makeInput(bitmap, crop) {
  // The network expects a square face box with 25% context around it.
  const size = 1.25*Math.max(crop.w,crop.h);
  const left = crop.x+(crop.w-size)/2, top = crop.y+(crop.h-size)/2;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = inputSize;
  const ctx = canvas.getContext('2d');
  ctx.fillRect(0,0,inputSize,inputSize);
  const scale = inputSize/size;
  ctx.drawImage(bitmap,-left*scale,-top*scale,bitmap.width*scale,bitmap.height*scale);
  const {data} = ctx.getImageData(0,0,inputSize,inputSize);
  const plane = inputSize**2;
  const input = new Float32Array(6*plane);
  for (let y=0;y<inputSize;y++) {
    for (let x=0;x<inputSize;x++) {
      const index=y*inputSize+x, flipped=y*inputSize+inputSize-1-x;
      for (let channel=0;channel<3;channel++) {
        const value=(data[4*index+channel]/255-mean[channel])/deviation[channel];
        input[channel*plane+index]=value;
        input[(channel+3)*plane+flipped]=value;
      }
    }
  }
  return {input,left,top,size};
}

function peakOffset(before,peak,after) {
  const [a,b,c]=[before,peak,after].map(value=>Math.log(Math.max(1e-5,value)));
  const curvature=a+c-2*b;
  return curvature < -1e-5 ? Math.max(-.5,Math.min(.5,(a-c)/(2*curvature))) : 0;
}

function decode(heatmaps, {left,top,size}) {
  const plane=heatmapSize**2, unit=size/heatmapSize;
  return flipOrder.map((partner,landmark)=>{
    const offset=landmark*plane, flipped=(landmarkCount+partner)*plane;
    const score=(x,y)=>(heatmaps[offset+y*heatmapSize+x]+heatmaps[flipped+y*heatmapSize+
      (heatmapSize-1-Math.max(0,x-1))])/2;
    let best=-Infinity, px=0, py=0;
    for (let y=0;y<heatmapSize;y++) {
      for (let x=0;x<heatmapSize;x++) {
        const value=score(x,y);
        if (value>best) {best=value;px=x;py=y;}
      }
    }
    const dx=px>0&&px<heatmapSize-1 ? peakOffset(score(px-1,py),best,score(px+1,py)) : 0;
    const dy=py>0&&py<heatmapSize-1 ? peakOffset(score(px,py-1),best,score(px,py+1)) : 0;
    return {x:left+(px+dx)*unit,y:top+(py+dy)*unit,score:best};
  });
}

export async function detectAnimeLandmarks(bitmap, crop) {
  // Read the bitmap before awaiting the shared model load, in case the dialog closes.
  const frame=makeInput(bitmap,crop);
  detector ??= createDetector().catch(error=>{detector=undefined;throw error;});
  const {session,Tensor}=await detector;
  const input=new Tensor('float32',frame.input,[2,3,inputSize,inputSize]);
  const {heatmaps}=await session.run({crops:input});
  return decode(heatmaps.data,frame);
}
