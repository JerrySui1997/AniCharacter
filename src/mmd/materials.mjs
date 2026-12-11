import * as THREE from 'three';

export const MMD_BASELINE = Object.freeze({skinColor:'#f4d2bf',eyeColor:'#c99658',hairColor:'#c19769',hairAccent:'#e8c18b',shirtColor:'#8b68a8',jacketColor:'#493650'});
const cache = new WeakMap();
const groups = {Face:'skinColor',Skin:'skinColor',Iris:'eyeColor',Fringe:'hairColor',Ponytail:'hairColor',Dress:'shirtColor',Lace:'jacketColor',Brocade:'jacketColor',Trim:'hairAccent'};

/** Acquire a derived texture; original pixels and alpha remain untouched. */
export function acquireMmdTexture(source, surface, appearance) {
 const keyName=groups[surface];
 if (!source || !keyName || typeof document === 'undefined') return {texture:source,release(){}};
 const chosen=(appearance[keyName]||MMD_BASELINE[keyName]).toLowerCase();
 const accent=(appearance.hairAccent||MMD_BASELINE.hairAccent).toLowerCase();
 const fabric=surface==='Dress'?(appearance.fabric||'solid'):(surface==='Brocade' && appearance.outfit==='shirt'?'stripe':'solid');
 const isHair=keyName==='hairColor';
 if(chosen===MMD_BASELINE[keyName] && (!isHair||accent===MMD_BASELINE.hairAccent) && fabric==='solid') return {texture:source,release(){}};
 const key=[surface,chosen,isHair?accent:'',fabric].join('|');
 let entries=cache.get(source);if(!entries){entries=new Map();cache.set(source,entries);}
 let entry=entries.get(key);
 if(!entry){
  const image=source.image;if(!image?.width||!image?.height)return {texture:source,release(){}};
  const canvas=document.createElement('canvas');const scale=Math.min(1,1024/Math.max(image.width,image.height));
  canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
  const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(image,0,0,canvas.width,canvas.height);
  const data=ctx.getImageData(0,0,canvas.width,canvas.height), pixels=data.data;
  const target=new THREE.Color(chosen), highlight=new THREE.Color(accent);
  const rgb=color=>{const c=color.clone().convertLinearToSRGB();return [c.r,c.g,c.b];};
  const base=rgb(target), hi=rgb(highlight);
  const baseline=rgb(new THREE.Color(MMD_BASELINE[keyName]));
  const accentBaseline=rgb(new THREE.Color(MMD_BASELINE.hairAccent));
  for(let i=0;i<pixels.length;i+=4){
   if(!pixels[i+3])continue;
   const r=pixels[i]/255,g=pixels[i+1]/255,b=pixels[i+2]/255;
   const lum=.2126*r+.7152*g+.0722*b;
   // Preserve ink and near-white glints, recoloring the middle tonal range.
   const mask=THREE.MathUtils.smoothstep(lum,.06,.25)*(1-THREE.MathUtils.smoothstep(lum,.88,.99));
   const highlightMix=isHair?THREE.MathUtils.smoothstep(lum,.56,.88)*.45:0;

   let weave=1;
   if(fabric!=='solid'){const pixel=i/4,x=pixel%canvas.width,y=Math.floor(pixel/canvas.width),step=Math.max(8,Math.round(canvas.width/28));if(x%step<2||(fabric==='check'&&y%step<2))weave=.8;}
   for(let c=0;c<3;c++){const original=pixels[i+c]/255, ratio=THREE.MathUtils.lerp(base[c]/Math.max(.08,baseline[c]),hi[c]/Math.max(.08,accentBaseline[c]),highlightMix), tone=original*THREE.MathUtils.clamp(ratio,.25,2.5)*weave;pixels[i+c]=Math.round(255*THREE.MathUtils.clamp(THREE.MathUtils.lerp(original,tone,mask),0,1));}
  }
  ctx.putImageData(data,0,0);
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=source.colorSpace;texture.flipY=source.flipY;texture.wrapS=source.wrapS;texture.wrapT=source.wrapT;texture.repeat.copy(source.repeat);texture.offset.copy(source.offset);texture.rotation=source.rotation;texture.center.copy(source.center);texture.channel=source.channel;texture.needsUpdate=true;
  entry={texture,refs:0};entries.set(key,entry);
 }
 entry.refs++;
 let released=false;
 return {texture:entry.texture,release(){if(released)return;released=true;if(--entry.refs===0){entry.texture.dispose();entries.delete(key);}}};
}


