import { Vector3 } from 'three';

// Search positions in the standard head's measured nose-relative millimeter space.
const sites = [
  ['Outer eye',69,25,-47], ['Inner eye',23,20,-28], ['Upper lid',45,35,-35],
  ['Lower lid',45,7,-36], ['Pupil',44,21,-33,'Eyes'], ['Brow',43,63,-37,'EyeBrows'],
  ['Cheek',75,-8,-65], ['Jaw',55,-35,-51], ['Mouth corner',13,-33,-23],
];
const midline = [['Nose tip',0,0,0],['Lips',0,-31,-17],['Chin',0,-60,-37]];

export function landmarkModel(avatar, { blendIdentities = false, sculpt = false } = {}) {
  const meshes = new Map();
  const rig = avatar.standard.faceFeatures;
  for (const [mesh] of avatar.sourceMeshes) {
    if (mesh.userData.sourceNode === rig.node) meshes.set(mesh.material.name, mesh);
  }
  const face = meshes.get('Face').geometry.attributes.position;
  const origin = new Vector3().fromBufferAttribute(face,153);
  const units = 138.17276 / (face.getX(53) - face.getX(699));
  const landmarks = [];
  function add(label,x,y,z,material='Face') {
    const mesh = meshes.get(material), geometry = mesh.geometry;
    const positions = geometry.attributes.position, morphs = geometry.morphAttributes.position;
    const target = new Vector3(x,y,z).divideScalar(units).add(origin);
    const point = new Vector3(), delta = new Vector3();
    let index=0, best=Infinity;
    for (let i=0;i<positions.count;i++) {
      const distance=point.fromBufferAttribute(positions,i).distanceToSquared(target);
      if (distance<best) {best=distance; index=i;}
    }
    point.fromBufferAttribute(positions,index);
    const offsets={};
    for (let i=0;i<morphs.length;i++) {
      const name=mesh.userData.sourceTargetNames[i];
      delta.fromBufferAttribute(morphs[i],index);
      if (name?.startsWith('Feature/')) {
        if (delta.lengthSq()) offsets[name.slice(8)]=delta.clone().multiplyScalar(units).toArray();
      } else if (name?.startsWith('FaceSide/')) {
        point.addScaledVector(delta,mesh.morphTargetInfluences[i]);
      } else if (name?.startsWith('Identity/')) {
        if (blendIdentities) offsets[name]=delta.clone().multiplyScalar(units).toArray();
        else point.addScaledVector(delta,mesh.morphTargetInfluences[i]);
      }
    }
    landmarks.push({label,base:point.sub(origin).multiplyScalar(units).toArray(),offsets,mesh,vertex:index});
  }
  for (const [label,x,y,z,material] of sites) {
    add('Left '+label.toLowerCase(),-x,y,z,material);
    add('Right '+label.toLowerCase(),x,y,z,material);
  }
  for (const site of midline) add(...site);
  if(sculpt)add('Nose bridge',0,15,-19);
  return landmarks;
}

export const angles = {front:0, quarterLeft:-45, quarterRight:45, left:-90, right:90};
export const referenceYaw = ref => ref.yaw ?? angles[ref.view];
export const supplementalInfluence = .35;
const identityPrefix = 'Identity/';

export function isLandmarkVisible(label, yaw) {
  const far=yaw<0?'Left ':'Right ';
  return !label.startsWith(far) || (Math.abs(yaw)<75 && (Math.abs(yaw)<35 || !/cheek|jaw/.test(label)));
}

export function usableReference(ref) {
  const positions=new Set();
  for(const {x,y,weight} of ref.points) {
    if(weight>0 && Number.isFinite(x) && Number.isFinite(y))positions.add(`${x},${y}`);
  }
  return positions.size>=3;
}

export function matchValues(appearance) {
  return {
    ...appearance.faceFeatures,
    ...Object.fromEntries(Object.entries(appearance.identityWeights??{}).map(([key,value])=>[identityPrefix+key,value])),
  };
}

export function matchedAppearance(values) {
  const entries=Object.entries(values);
  return {
    faceFeatures:Object.fromEntries(entries.filter(([key])=>!key.startsWith(identityPrefix))),
    identityWeights:Object.fromEntries(entries.filter(([key])=>key.startsWith(identityPrefix))
      .map(([key,value])=>[key.slice(identityPrefix.length),value])),
  };
}

export function projectPoint(site,values,view) {
  const [x,y,z]=site.base;
  const degrees=typeof view==='string'?angles[view]:referenceYaw(view);
  const yaw=degrees*Math.PI/180, cos=Math.cos(yaw), sin=Math.sin(yaw);
  let u=x*cos+z*sin, v=y;
  for (const [key,d] of Object.entries(site.offsets)) {
    u+=(d[0]*cos+d[2]*sin)*(values[key]??0);
    v+=d[1]*(values[key]??0);
  }
  return [u,-v];
}

// Eliminate each picture's translation, scale and roll before comparing dial settings.
export function matchError(model,refs,values) {
  return errorFromRows(refs.map(ref=>({...ref,rows:ref.points.filter(p=>p.weight>0)
    .map(p=>[...projectPoint(model[p.index],values,ref),p])})));
}

function errorFromRows(refs) {
  let total=0;
  for (const ref of refs) {
    const {rows}=ref;
    if (rows.length<3) continue;
    let w=0,sx=0,sy=0,tx=0,ty=0;
    for (const [x,y,p] of rows) { w+=p.weight; sx+=p.weight*x; sy+=p.weight*y; tx+=p.weight*p.x; ty+=p.weight*p.y; }
    let dot=0,cross=0,source=0,target=0;
    for (const [x,y,p] of rows) {
      const a=x-sx/w,b=y-sy/w,c=p.x-tx/w,d=p.y-ty/w;
      dot+=p.weight*(a*c+b*d); cross+=p.weight*(a*d-b*c);
      source+=p.weight*(a*a+b*b); target+=p.weight*(c*c+d*d);
    }
    if (source*target>0) total+=(ref.influence??1)*Math.max(0,1-(dot*dot+cross*cross)/(source*target));
  }
  return total;
}

export function fitReferences(model,refs,initial={}, {quick=false,bounds={}}={}) {
  const values={...initial};
  const keys=[...new Set(model.flatMap(site=>Object.keys(site.offsets)))];
  const identities=keys.filter(key=>key.startsWith(identityPrefix));
  const features=keys.filter(key=>!key.startsWith(identityPrefix));
  for(const [key,{min,max}] of Object.entries(bounds)) {
    if(features.includes(key))values[key]=Math.max(min,Math.min(max,values[key]??0));
  }
  const observations=refs.map(ref=>{
    const angle=referenceYaw(ref)*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
    const rows=[], projections=[];
    for(const point of ref.points) {
      if(!point.weight)continue;
      const {base:[x,y,z],offsets}=model[point.index];
      projections.push([x*cos+z*sin,-y,Object.entries(offsets).map(([key,[dx,dy,dz]])=>[key,dx*cos+dz*sin,-dy])]);
      rows.push([0,0,{...point,weight:point.weight**3}]);
    }
    return {...ref,rows,projections};
  });
  function error() {
    for(const {rows,projections} of observations) {
      for(let j=0;j<rows.length;j++) {
        let [x,y,offsets]=projections[j];
        for(const [key,dx,dy] of offsets) {
          const value=values[key]??0;
          x+=value*dx; y+=value*dy;
        }
        rows[j][0]=x; rows[j][1]=y;
      }
    }
    return errorFromRows(observations);
  }
  const startError=error();
  // For inconsistent references, make a heavily distorted face cost more than a modest residual.
  const influence=Math.max(1,refs.reduce((sum,ref)=>sum+(ref.influence??1),0));
  const meanError=startError/influence;
  const hasSuggestions=refs.some(ref=>ref.points.some(point=>point.weight>0&&point.weight<1));
  const penalty=((hasSuggestions ? .00012 : 0)+.1*Math.min(.08,meanError)**1.5)*influence;
  function objective() {
    const movement=features.reduce((sum,key)=>sum+((values[key]??0)-(initial[key]??0))**2,0);
    const blend=identities.reduce((sum,key)=>sum+((values[key]??0)-(initial[key]??0))**2,0);
    return error()+penalty*(movement+blend);
  }
  let best=objective();
  for (const step of quick?[.5,.25,.125,.0625]:[.5,.25,.125,.0625,.03125]) {
    for (let pass=0;pass<(quick?1:4);pass++) {
      let improved=false;
      for (const to of identities) {
        for (const from of [null,...identities]) {
          if (from===to) continue;
          const oldTo=values[to]??0, oldFrom=values[from]??0;
          const available=from?oldFrom:Math.max(0,1-identities.reduce((sum,key)=>sum+(values[key]??0),0));
          const amount=Math.min(step,available);
          if (!amount) continue;
          values[to]=oldTo+amount;
          if (from) values[from]=oldFrom-amount;
          const error=objective();
          if (error<best-1e-9) {best=error; improved=true;}
          else {
            values[to]=oldTo;
            if (from) values[from]=oldFrom;
          }
        }
        // Return weight to the carrier if that would improve the fit.
        const current=values[to]??0;
        values[to]=Math.max(0,current-step);
        const error=objective();
        if (error<best-1e-9) {best=error; improved=true;}
        else values[to]=current;
      }
      for (const key of features) {
        const current=values[key]??0;
        const {min,max}=bounds[key]??{min:-1,max:1};
        let chosen=current;
        for (const direction of [-1,1]) {
          values[key]=Math.max(min,Math.min(max,current+direction*step));
          const error=objective();
          if (error<best-1e-9) {best=error; chosen=values[key]; improved=true;}
        }
        values[key]=chosen;
      }
      if (!improved) break;
    }
  }
  return Object.fromEntries(Object.entries(values).filter(([,v])=>v!==0));
}




