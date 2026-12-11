import { zlibSync } from 'three/addons/libs/fflate.module.js';

import {artworkSampler} from './iris-artwork.mjs';
const tau=2*Math.PI;
const clamp=(x, min=0, max=1)=>Math.min(max,Math.max(min,x));
const radial=(x,y)=>Math.hypot(x,y);
const hex=color=>[1,3,5].map(n=>parseInt(color.slice(n,n+2),16));

function smoothBand(lo,hi,value){
  const t=clamp((value-lo)/(hi-lo));
  return t*t*(3-2*t);
}

function polygon(radius,angle,sides) {
  const sector=tau/sides;
  const offset=((angle+sector*.5)%sector+sector)%sector-sector*.5;
  return radius*Math.cos(offset)/Math.cos(Math.PI/sides);
}

// Each function crosses 1 at its outline. Rotation and stretch are applied before evaluating it.
function shape(name,x,y,r,a) {
  switch(name) {
    case 'round': return r;
    case 'oval': return Math.hypot(x*1.48,y);
    case 'square': return (x**4+y**4)**.25;
    case 'diamond': return Math.abs(x)+Math.abs(y);
    case 'hexagon': return polygon(r,a,6);
    case 'star': {
      const sector=tau/5;
      const tip=Math.abs(((a+Math.PI/2+sector*.5)%sector+sector)%sector-sector*.5)/(sector*.5);
      return r/(1-.51*tip);
    }
    case 'flower': return r/(.79+.19*Math.cos(6*a));
    case 'cat': return y*y+Math.abs(x)*3.3;
    case 'bar': return Math.hypot(x,3.15*y);
    case 'cross': return Math.min(Math.max(Math.abs(x),Math.abs(y)*3),Math.max(Math.abs(x)*3,Math.abs(y)));
    case 'heart': return Math.hypot(x,y+.6*Math.abs(x))+.2*Math.max(0,y);
    case 'ring': return Math.max(r,.52/Math.max(.001,r));
    case 'crescent': return Math.max(r,.83/radial(x-.54,y+.15));
    default: return Infinity;
  }
}

function shapeSampler(name,scale,aspect,turn) {
  const angle=turn*tau/360, cos=Math.cos(angle), sin=Math.sin(angle);
  return (x,y)=>{
    const u=(x*cos+y*sin)/(scale*aspect), v=(-x*sin+y*cos)/scale;
    return shape(name,u,v,radial(u,v),Math.atan2(v,u));
  };
}

// Each strand occupies a periodic angular cell and fades over its own radial interval.
const strands=Array.from({length:89},(_,i)=>{
  const noise=s=>{const v=Math.sin(i*78.233+s*37.719)*43758.5453;return v-Math.floor(v);};
  return {center:.24+.52*noise(1),width:.21+.19*noise(2),start:.28+.31*noise(3),
    end:.65+.32*noise(4),bend:(noise(5)-.5)*.65,contrast:(noise(6)-.48)*2.1};
});
function paintedFiber(angle,radius,x,y){
  const cell=(angle/tau+.5)*strands.length;
  const i=Math.floor(cell),strand=strands[i%strands.length];
  const across=(cell-i-strand.center-strand.bend*(radius-.6))/strand.width;
  const taper=clamp((radius-strand.start)/.14)*clamp((strand.end-radius)/.17);
  const fan=.23+.77*(.5+.5*Math.cos(angle*7+1.3*Math.sin(angle*3)))**2;
  const local=clamp(1-.9*Math.max(0,y)-.8*Math.exp(-((x-.16)**2/.14+(y+.65)**2/.05)));
  const broad=Math.sin(23*angle+.9*Math.sin(7*angle)+radius*3);
  const mid=clamp((radius-.32)/.2)*clamp((.96-radius)/.25);
  return (strand.contrast*Math.exp(-across*across)*taper*.65+broad*mid*.42)*fan*local;
}

export function makeEyePixels(paint,size) {
  const pixels=new Uint8Array(size*size*4);
  const iris=shapeSampler(paint.irisShape,paint.irisScale,paint.irisAspect,paint.irisTurn);
  const pupil=shapeSampler(paint.pupilShape,paint.pupilScale,paint.pupilAspect,paint.pupilTurn);
  const irisColor=hex(paint.irisColor), rimColor=hex(paint.rimColor), pupilColor=hex(paint.pupilColor);
  const artwork=paint.irisArtwork&&artworkSampler(paint.irisArtwork,paint);
  const turn=paint.irisTurn*tau/360, cos=Math.cos(turn),sin=Math.sin(turn);
  const glowColor=hex(paint.irisGlowColor),reflectionColor=hex(paint.irisReflectionColor);
  const innerRingColor=hex(paint.irisRingColor);
  const edge=2.5/size;
  // Keep at least one texel of feather at each highlight's own scale.
  const softness=1-(paint.catchlightHardness??0);
  const primaryFeather=Math.min(1,Math.max(softness,1/(size*.476*.095)));
  const secondaryFeather=Math.min(1,Math.max(softness,1/(size*.476*.053)));
  for(let j=0;j<size;j++) for(let i=0;i<size;i++) {
    // The standard iris uses the same V-down UV disk for both eyes.
    const x=((i+.5)/size-.504)/.412, y=((j+.5)/size-.504)/.476;
    const radius=iris(x,y), coverage=clamp((1-Math.max(radial(x,y),radius))/edge+.5);
    if(!coverage) continue;
    const angle=Math.atan2(y,x);
    const regularFiber=(Math.sin(angle*37+radius*6)+Math.sin(angle*61-radius*13)*.45)*.13*paint.irisFibers;
    const variation=paint.irisVariation??0;
    const fiber=regularFiber*(1-variation)+(variation?paintedFiber(angle,radius,x,y)*paint.irisFibers*variation:0);
    const tone=1+fiber+.19*y-.13*(1-radius);
    const rim=paint.irisRim>0 ? clamp((radius-1+paint.irisRim)/paint.irisRim) : 0;
    const pupilDistance=pupil(x,y);
    const pupilMix=clamp((1-pupilDistance)/(edge+.18*paint.irisGlaze)+.5);
    const sparkle=paint.catchlight*Math.max(
      clamp((1-Math.hypot((x+.25)/.13,(y+.34)/.095))/primaryFeather),
      .62*clamp((1-Math.hypot((x-.24)/.065,(y-.22)/.053))/secondaryFeather),
    );
    let sampled;
    if(artwork){
      const u=(x*cos+y*sin)/(paint.irisScale*paint.irisAspect),v=(-x*sin+y*cos)/paint.irisScale;
      const length=Math.hypot(u,v);
      const pupilRadius=pupil(x,y);
      const boundary=paint.pupilShape==='none'?0:clamp(length/(pupilRadius||1),0,.98);
      sampled=artwork(u,v,boundary,rim);
    }
    const shadow=paint.irisDepth*clamp((.25-y)*1.15);
    const reflection=paint.irisDepth*Math.exp(-((x-.16)**2/.09+(y+.65)**2/.035));
    const glow=paint.irisGlow*clamp(y+.1)*Math.exp(-((radius-.7)**2)/.09);
    const halo=paint.irisHalo*Math.exp(-((pupil(x,y)-1.4)**2)/.075);
    // A narrow copper arc on the left broadens and softens toward the lower iris.
    const ringRadius=.49+.024*Math.sin(angle*3+.7);
    const ringWidth=.026+.065*clamp(.5+y);
    const ring=variation*paint.irisHalo*Math.exp(-(((radius-ringRadius)/ringWidth)**2))
      *clamp(.45-.58*Math.cos(angle)+.44*Math.sin(angle));
    // A warm translucent inner field ends in an interrupted, tapered folded edge.
    let wash=0, fold=0, reflectedEdge=0;
    if(paint.irisRingStrength && pupilMix<1){
      const u=(x*cos+y*sin)/(paint.irisScale*paint.irisAspect);
      const v=(-x*sin+y*cos)/paint.irisScale;
      const a=Math.atan2(v,u), r=Math.hypot(u*1.07,v*.94);
      const lip=paint.irisRingRadius*(1+.026*Math.sin(3*a+.3)+.013*Math.sin(6*a-.6));
      const d=r-lip, soft=paint.irisRingFeather;
      const lower=clamp(.48+.55*Math.sin(a));
      const left=clamp(-Math.cos(a));
      const strength=paint.irisRingStrength*(1-pupilMix);
      const daylight=clamp(.68+.36*Math.sin(a)-.18*Math.cos(a));
      const t=clamp(.5-d/(.045+.17*soft));
      wash=strength*t*t*(3-2*t)*daylight*(.65+.27*clamp(r/lip));
      const arc=clamp(.32-.38*Math.cos(a)+.38*Math.sin(a)+.22*Math.cos(3*a-.8));
      const width=.009+.016*soft+.014*left;
      fold=strength*arc*Math.exp(-((d/width)**2));
      reflectedEdge=strength*lower*(1-.72*left)*Math.exp(-(((d-.03)/(.022+.03*soft))**2));
    }
    // Paint the transmitted crescent into the iris, then composite the corneal reflection above it.
    const transmitted=paint.irisTransmission;
    // Broad amber planes share a curved lower edge; their upper edges catch light at different heights.
    let crescent=0, amberRim=0, copper=0, facet=0, goldPatch=0;
    if(transmitted && y>-.25){
      const direction=Math.abs(angle);
      const lower=smoothBand(-.24,.40,y);
      const leftPlane=smoothBand(1.90,2.22,direction);
      const rightPlane=1-smoothBand(.58,.88,direction);
      const ridge=.48+.075*Math.cos(3*direction+.4)+.11*leftPlane-.08*rightPlane;
      // A local transmitted patch crosses the copper lip near five o'clock.
      const lipDistance=(radius-paint.irisRingRadius-.055)/.215;
      const patchAngle=(direction-1.01)/.43;
      goldPatch=transmitted*lower*Math.exp(-lipDistance*lipDistance-patchAngle*patchAngle);
      fold*=1-.88*goldPatch;
      wash*=1-.51*goldPatch;
      const strandsAtEdge=.012*Math.sin(39*direction+2*radius)*paint.irisFibers;
      const inside=smoothBand(ridge-.075,ridge+.145,radius+strandsAtEdge);
      const outside=1-smoothBand(.78,.97,radius);
      crescent=transmitted*lower*inside*outside*(.77-.23*leftPlane+.10*rightPlane);
      facet=lower*inside*(.5+.5*Math.cos(2*direction-.3));
      amberRim=transmitted*lower*smoothBand(.80,.97,radius);
      copper=transmitted*lower*(1-inside)*(.36+.24*Math.cos(2*direction));
    }
    const opticalDepth=transmitted*clamp(.44-.45*y+.31*radius);
    const glaze=paint.irisGlaze;
    // The reflection opens toward the upper rim. Each strand shifts the inner fade.
    let sky=0, violet=0;
    if(glaze && y<0){
      const azimuth=angle+Math.PI/2;
      const sector=smoothBand(-.025,.085,azimuth)*(1-smoothBand(.48,1.27,azimuth));
      if(sector){
        const cell=(angle/tau+.5)*strands.length;
        const index=Math.floor(cell), strand=strands[index%strands.length];
        const across=(cell-index-strand.center-strand.bend*(radius-.6))/strand.width;
        const filament=Math.exp(-across*across);
        const breakup=filament*strand.contrast;
        const fanEdge=smoothBand(.28,1.1,azimuth);
        const inner=.34+.18*fanEdge+.055*Math.sin(azimuth*5+.4)+.04*breakup;
        const t=clamp((radius-inner)/.49);
        const fade=t*t*(3-2*t);
        const rimFade=clamp((1-radius)/.12);
        const light=glaze*sector*fade*rimFade;
        const selected=smoothBand(.20,.79,strand.contrast)*filament;
        sky=light*(.73-.33*fanEdge+.14*selected*(1-t));
        violet=light*fanEdge*.46;
      }
    }
    const veil=glaze*Math.exp(-((x+.12)**2/.21+(y+.30)**2/.14))*.20;
    // Keep the pupil perimeter dark while light catches its warm interior.
    const pupilCore=glaze*pupilMix*Math.exp(-2.6*pupilDistance*pupilDistance);
    const pupilReflection=pupilCore*Math.exp(-(((y/paint.pupilScale+.28)/.41)**2));
    const offset=(j*size+i)*4;
    for(let channel=0;channel<3;channel++) {
      const pigment=irisColor[channel]*tone*(1-rim)+rimColor[channel]*rim;
      let ink=pigment*(1-pupilMix)+pupilColor[channel]*pupilMix;
      if(sampled){
        const rimEdit=(paint.irisRim-.2)*rim;
        const painted=sampled[channel]*(1+fiber)+(rimColor[channel]-sampled[channel])*rimEdit;
        ink+=(painted-ink)*paint.irisArtworkMix;
      }
      ink*=1-.64*shadow;
      ink+=(reflectionColor[channel]-ink)*reflection*.72;
      ink+=(glowColor[channel]-ink)*clamp(glow+halo*.45*(1-variation));
      ink+=(irisColor[channel]*[.91,.49,.48][channel]-ink)*ring*.72;
      ink+=(innerRingColor[channel]-ink)*wash;
      ink+=(innerRingColor[channel]*[.54,.34,.43][channel]-ink)*fold*.83;
      ink+=(glowColor[channel]-ink)*reflectedEdge*.33;
      ink*=1-opticalDepth*[.10,.36,.57][channel];
      const warmEdge=irisColor[channel]*[.90,.76,.60][channel];
      ink+=(warmEdge-ink)*amberRim*.78*(1-pupilMix);
      ink+=(innerRingColor[channel]-ink)*copper*.44*(1-pupilMix);
      const honey=glowColor[channel]*(1+facet*[0,.035,-.12][channel]);
      ink+=(honey-ink)*crescent*.76*(1-pupilMix);
      ink+=(glowColor[channel]-ink)*goldPatch*.64*(1-pupilMix);
      ink+=(innerRingColor[channel]-ink)*pupilCore*.17;
      ink+=(reflectionColor[channel]-ink)*pupilReflection*.22;
      const violetLight=reflectionColor[channel]*[1.12,.77,1.03][channel];
      ink+=(violetLight-ink)*violet;
      ink+=(reflectionColor[channel]-ink)*clamp(sky+veil);
      pixels[offset+channel]=Math.round(clamp(ink*(1-sparkle)+255*sparkle,0,255));
    }
    pixels[offset+3]=Math.round(255*coverage);
  }
  return pixels;
}

function pngChunk(name,data) {
  const chunk=new Uint8Array(data.length+12), view=new DataView(chunk.buffer);
  view.setUint32(0,data.length);
  chunk.set(new TextEncoder().encode(name),4);
  chunk.set(data,8);
  let crc=-1;
  for (const byte of chunk.subarray(4,-4)) {
    crc^=byte;
    for(let i=0;i<8;i++) crc=(crc>>>1)^((crc&1)?0xedb88320:0);
  }
  view.setUint32(chunk.length-4,crc^-1);
  return chunk;
}

/** Encode row-major RGBA without a DOM canvas or asynchronous exporter. */
export function encodeRgbaPng(pixels,size) {
  const header=new Uint8Array(13), view=new DataView(header.buffer);
  view.setUint32(0,size);view.setUint32(4,size);header.set([8,6],8);
  const row=size*4,stride=row+1, raw=new Uint8Array(size*stride);
  for(let j=0;j<size;j++) raw.set(pixels.subarray(j*row,(j+1)*row),j*stride+1);
  const chunks=[Uint8Array.of(137,80,78,71,13,10,26,10),pngChunk('IHDR',header),
    pngChunk('IDAT',zlibSync(raw)),pngChunk('IEND',new Uint8Array())];
  const result=new Uint8Array(chunks.reduce((sum,chunk)=>sum+chunk.length,0));
  let offset=0;
  for(const chunk of chunks) {result.set(chunk,offset);offset+=chunk.length;}
  return result;
}

