import {captureIris} from './iris-artwork.mjs';
const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
const hex=p=>'#'+p.slice(0,3).map(v=>v.toString(16).padStart(2,'0')).join('');
const tone=p=>p[0]*.299+p[1]*.587+p[2]*.114;
const quantile=(sorted,q)=>sorted[Math.floor((sorted.length-1)*q)];
const libraryKey='anicharacter.eyePresets.v1';

const amber={name:'Amber glass',kind:'iris',features:{},paint:{
  irisColor:'#c16c3f',rimColor:'#432735',pupilColor:'#3d211d',irisTransmission:.92,irisGlaze:.86,irisDepth:.82,irisGlow:.64,
  irisGlowColor:'#ffd27e',irisReflectionColor:'#7899b1',irisHalo:0,irisRingStrength:.68,irisRingRadius:.48,irisRingFeather:.55,irisRingColor:"#ea7545",irisFibers:.19,irisVariation:1,
  irisRim:.18,pupilScale:.31,pupilAspect:.74,catchlight:.22,
}};
function savedPresets(){
  try {return JSON.parse(localStorage.getItem(libraryKey)||'[]');} catch {return [];}
}
export function eyePresets(){return [amber,...savedPresets()];}
export function saveEyePreset(preset){
  localStorage.setItem(libraryKey,JSON.stringify([...savedPresets(),preset]));
}

/** Estimate native face controls from a tightly bounded feature in the reference. */
export function sampleFeature(kind,{width,height,data}){
  const pixels=[],middle=[],edge=[],center=[];
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=(y*width+x)*4;
    if(data[i+3]<128)continue;
    const u=(x+.5)/width*2-1,v=(y+.5)/height*2-1,r=Math.hypot(u,v);
    if(kind==='iris'&&r>1)continue;
    const p=[data[i],data[i+1],data[i+2],u,v,r];
    pixels.push(p);
    if(r<.26)center.push(p);
    if(r>.4&&r<.84)middle.push(p);
    if(r>.85)edge.push(p);
  }
  if(!pixels.length)throw Error('Select an area with visible pixels.');
  const sort=list=>list.sort((a,b)=>tone(a)-tone(b));
  sort(pixels);
  const pick=(list,q)=>quantile(list.length?sort(list):pixels,q);
  if(kind==='iris'){
    const pupil=pick(center,.35),iris=pick(middle,.55),rim=pick(edge,.35);
    const dark=pixels.filter(p=>p[5]<.84&&tone(p)<(tone(pupil)+tone(iris))/2);

    const paint={irisShape:'round',irisAspect:clamp(width/height,.45,1.4),irisColor:hex(iris),
      rimColor:hex(rim),pupilColor:hex(pupil),pupilShape:'round',pupilScale:clamp(Math.sqrt(dark.length/pixels.length),.1,.86),
      irisScale:1,irisTurn:0,pupilTurn:0,pupilAspect:1,irisFibers:0,irisRim:.2,catchlight:0,irisArtworkMix:1};
    paint.irisArtwork=captureIris(width,height,data,paint);
    return {paint,features:{}};
  }
  const ink=quantile(pixels,.15), threshold=tone(ink)+(tone(quantile(pixels,.9))-tone(ink))*.3;
  const stroke=pixels.filter(p=>tone(p)<=threshold);
  const thickness=stroke.length/(width*width);
  const features=kind==='brow'?{browThickness:clamp((thickness-.09)*8,-1,1),
    browArch:clamp((height/width-thickness-.08)*4,-1,1)}:
    {lashThickness:clamp((thickness-.055)*10,-1,1)};
  return {paint:{[kind+'Color']:hex(ink)},features};
}
