import { pairedFaceFeatures } from './controls.mjs';

const handles = {
  'outer eye': ['eyeWidth','eyeTilt','eyeSpacing'], 'inner eye': ['eyeWidth','innerCorner','eyeTilt'],
  'upper lid': ['eyeOpening','eyeHeight'], 'lower lid': ['eyeOpening','eyeHeight'],
  brow: ['browHeight','browSpacing','browTiltAngle'], cheek: ['cheekWidth','cheekHeight','cheekFullness'],
  jaw: ['jawWidth','jawAngle'], 'mouth corner': ['mouthWidth','mouthCorners'],
  'nose tip': ['tipDepth','noseLength','tipAngle'], 'nose bridge': ['bridgeDepth','bridgeWidth'],
  lips: ['mouthHeight','mouthDepth','upperLip','lowerLip'], chin: ['chinLength','chinDepth','chinWidth'],
};

export function sculptHandles(sites) {
  return sites.flatMap(site=>{
    const [prefix]=site.label.split(' ');
    const side=prefix==='Left'?0:prefix==='Right'?1:null;
    const region=(side===null?site.label:site.label.slice(prefix.length+1)).toLowerCase();
    return Object.hasOwn(handles,region)?[{site,side,keys:handles[region]}]:[];
  });
}

const bounded=(value,min=-1,max=1)=>Math.max(min,Math.min(max,value));
const compact=values=>Object.fromEntries(Object.entries(values).filter(([,value])=>Math.abs(value)>1e-8));

export function faceSides(face,key) {
  const mean=face.faceFeatures[key]??0, difference=face.faceAsymmetry[key]??0;
  return [mean+difference,mean-difference];
}

export function applySculptOffsets(face,offsets) {
  const features={...face.faceFeatures}, asymmetry={...face.faceAsymmetry};
  for(const [key,delta] of Object.entries(offsets)) {
    if(!pairedFaceFeatures.has(key)){features[key]=bounded((features[key]??0)+delta[0]);continue;}
    const [left,right]=faceSides(face,key).map((value,index)=>value+delta[index]);
    const difference=bounded((left-right)*.5), limit=1-Math.abs(difference);
    features[key]=bounded((left+right)*.5,-limit,limit);
    asymmetry[key]=difference;
  }
  return {faceFeatures:compact(features),faceAsymmetry:compact(asymmetry)};
}

export function photoFeatureBounds(asymmetry,offsets) {
  const bounds={};
  for(const key of new Set([...Object.keys(asymmetry),...Object.keys(offsets)])) {
    const side=asymmetry[key]??0, limit=1-Math.abs(side);
    const [left,right]=offsets[key]??[0,0];
    const shifts=pairedFaceFeatures.has(key)?[side+left,-side+right]:[left];
    const min=Math.max(-limit,-1-Math.min(...shifts));
    const max=Math.min(limit,1-Math.max(...shifts));
    bounds[key]=min<=max?{min,max}:{min:-limit,max:limit};
  }
  return bounds;
}

export function sculptWeights(key,side,symmetric) {
  if(!pairedFaceFeatures.has(key) || symmetric || side===null)return [1,1];
  return side===0?[1,0]:[0,1];
}

export function sculptLimits(face,key,weights) {
  const values=faceSides(face,key).filter((_,index)=>weights[index]);
  return {min:-1-Math.min(...values),max:1-Math.max(...values)};
}

// A small bounded least-squares solve in screen pixels for the selected region.
export function solveSculptDrag(axes,dx,dy) {
  const amounts=axes.map(()=>0);
  const damping=Math.max(1,...axes.map(({x,y})=>x*x+y*y))*.04;
  let remainingX=dx,remainingY=dy;
  for(let pass=0;pass<16;pass++)for(const [i,{x,y,min,max}] of axes.entries()) {
    const previous=amounts[i];
    const next=bounded(previous+(remainingX*x+remainingY*y-damping*previous)/(x*x+y*y+damping),min,max);
    remainingX-=(next-previous)*x;
    remainingY-=(next-previous)*y;
    amounts[i]=next;
  }
  return compact(Object.fromEntries(axes.map(({key},i)=>[key,amounts[i]])));
}
