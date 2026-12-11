import {validIrisArtwork} from './iris-artwork.mjs';
export const irisShapes={
  round:'Round', oval:'Oval', square:'Rounded square', diamond:'Diamond',
  hexagon:'Hexagon', star:'Five-point star', flower:'Six-petal flower',
};
export const pupilShapes={
  ...irisShapes, cat:'Cat slit', bar:'Horizontal bar', cross:'Cross',
  heart:'Heart', ring:'Ring', crescent:'Crescent', none:'No pupil',
};

export const paintDefaults=Object.freeze({
  skinTone:'#efd3c5', cheekColor:'#be6863', cheekAmount:0, lipColor:'#a15c56', lipAmount:0,
  browColor:'#291e20', lashColor:'#23191e', scleraColor:'#fff8ed',
  irisColor:'#628575', rimColor:'#253d38', pupilColor:'#172123',
  irisTransmission:0, irisGlaze:0, irisRingColor:"#e77742", irisRingStrength:0, irisRingRadius:.49, irisRingFeather:.5, irisVariation:0, irisDepth:0, irisGlow:0, irisHalo:0, irisGlowColor:"#ffc779", irisReflectionColor:"#769ec1", irisArtworkMix:1, irisShape:'round', irisScale:1, irisAspect:1, irisTurn:0, irisRim:.2, irisFibers:.35,
  pupilShape:'round', pupilScale:.43, pupilAspect:1, pupilTurn:0, catchlight:.6, catchlightHardness:0,
});

export const paintRanges={
  cheekAmount:[0,1], lipAmount:[0,1],
  irisTransmission:[0,1], irisGlaze:[0,1], irisRingStrength:[0,1], irisRingRadius:[.22,.8], irisRingFeather:[0,1], irisVariation:[0,1], irisDepth:[0,1], irisGlow:[0,1], irisHalo:[0,1], irisArtworkMix:[0,1], irisScale:[.55,1], irisAspect:[.45,1.4], irisTurn:[-180,180], irisRim:[0,.45], irisFibers:[0,1],
  pupilScale:[.1,.86], pupilAspect:[.35,1.8], pupilTurn:[-180,180], catchlight:[0,1], catchlightHardness:[0,1],
};

export const paintColors=Object.keys(paintDefaults).filter(key=>paintDefaults[key][0]==='#');

export function readFacePaint(source={}) {
  if (!source || typeof source!=='object' || Array.isArray(source)) throw new Error('Face paint must be an object.');
  const result={};
  for (const [key,value] of Object.entries(source)) {
    if(key==='irisArtwork' && validIrisArtwork(value)) result[key]=value;
    else if (paintColors.includes(key) && typeof value==='string' && /^#[0-9a-f]{6}$/i.test(value)) result[key]=value.toLowerCase();
    else if (typeof value==='string' && ((key==='irisShape' && Object.hasOwn(irisShapes,value)) ||
      (key==='pupilShape' && Object.hasOwn(pupilShapes,value)))) result[key]=value;
    else if (Object.hasOwn(paintRanges,key) && Number.isFinite(value) && value>=paintRanges[key][0] && value<=paintRanges[key][1]) result[key]=value;
    else throw new Error('Invalid face paint setting: '+key+'.');
  }
  return result;
}

export const hasEyePaint=paint=>Object.keys(paint).some(key=>/^(iris|pupil|rim|catchlight)/.test(key));
