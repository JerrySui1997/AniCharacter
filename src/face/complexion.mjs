import { Color } from 'three';
import { paintDefaults } from './paint-controls.mjs';

export function complexionTint(skinTone) {
  const base=new Color(paintDefaults.skinTone), skin=new Color(skinTone);
  return new Color(skin.r/base.r,skin.g/base.g,skin.b/base.b);
}

const bytes=color=>[1,3,5].map(index=>parseInt(color.slice(index,index+2),16));
const rgbToLinear=value=>value<=.04045?value/12.92:((value+.055)/1.055)**2.4;
const linearToRgb=value=>value<=.0031308?12.92*value:1.055*value**(1/2.4)-.055;

// The Kestern UV atlas has two separate sclera islands below the face shell.
function atlasRegion(u,v) {
  const sideU=Math.min(u,1-u);
  if(v>.814&&v<.894&&sideU>.193&&sideU<.272)return 'eyes';
  if(v<.233&&sideU>.24&&sideU<.317)return 'mouth';
  return 'skin';
}

export function paintFacePixels(source,pixelsWide,pixelsHigh,values) {
  const data=new Uint8Array(source);
  const tint=complexionTint(values.skinTone??paintDefaults.skinTone).toArray();
  const tone=tint.map(multiplier=>Uint8Array.from({length:256},(_,value)=>
    Math.round(255*linearToRgb(Math.min(1,rgbToLinear(value/255)*multiplier)))));
  const sclera=values.scleraColor?bytes(values.scleraColor):null;
  for(let y=0;y<pixelsHigh;y++) for(let x=0;x<pixelsWide;x++) {
    const offset=(y*pixelsWide+x)*4;
    const region=atlasRegion((x+.5)/pixelsWide,(y+.5)/pixelsHigh);
    if(region==='mouth')continue;
    if(region==='eyes'&&data[offset+2]>=238) {
      if(sclera) data.set(sclera,offset);
      continue;
    }
    if(values.skinTone) for(let c=0;c<3;c++)data[offset+c]=tone[c][data[offset+c]];
  }
  return data;
}

export function makeFacePixels(image,values,size) {
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=size;
  const context=canvas.getContext('2d',{willReadFrequently:true});
  context.drawImage(image,0,0,size,size);
  const {data}=context.getImageData(0,0,size,size);
  return paintFacePixels(data,size,size,values);
}
