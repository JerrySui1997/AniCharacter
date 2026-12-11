import { isLandmarkVisible, projectPoint, referenceYaw } from './reference-fit.mjs';

const animePoints = new Map([
  ['Left outer eye',11], ['Left inner eye',13], ['Left upper lid',12], ['Left lower lid',15], ['Left brow',6],
  ['Right outer eye',19], ['Right inner eye',17], ['Right upper lid',18], ['Right lower lid',21], ['Right brow',9],
  ['Nose tip',23], ['Left mouth corner',24], ['Lips',25], ['Right mouth corner',26], ['Chin',2],
]);

export const supportsAnimeLandmarks = ref => Math.abs(referenceYaw(ref))<=50;

/** Place the model within a brow-to-chin crop, then search local ink and silhouette edges. */
export function suggestPoints(model,values,ref) {
  const {image,crop}=ref, {width,height,data}=image;
  const angle=referenceYaw(ref);
  const sites=model.map((site,index)=>({index,label:site.label,pos:projectPoint(site,values,ref)}))
    .filter(({label})=>isLandmarkVisible(label,angle));
  const xs=sites.map(s=>s.pos[0]), ys=sites.map(s=>s.pos[1]);
  const loX=Math.min(...xs),loY=Math.min(...ys);
  const dx=Math.max(...xs)-loX,dy=Math.max(...ys)-loY;
  const seed=([x,y])=>[crop.x+(x-loX)/dx*crop.w,crop.y+(y-loY)/dy*crop.h];
  const eyes=sites.filter(site=>site.label.endsWith('pupil'));
  let guidedSeed=seed;
  if (ref.eyeGuide?.length===2 && eyes.length===2) {
    const [left,right]=eyes.map(site=>seed(site.pos));
    const [a,b]=ref.eyeGuide;
    const sourceY=(left[1]+right[1])/2, targetY=(a.y+b.y)/2, bottom=crop.y+crop.h;
    const eyeScale=Math.min(1.35,Math.max(.65,(b.x-a.x)/Math.max(1,right[0]-left[0])));
    guidedSeed=pos=>{
      const [x,y]=seed(pos), across=(x-left[0])/Math.max(1,right[0]-left[0]);
      const rowShift=(across-.5)*((b.y-a.y)-(right[1]-left[1]));
      const below=y>=sourceY?(bottom-targetY)/Math.max(1,bottom-sourceY):1;
      return [(a.x+b.x)/2+(x-(left[0]+right[0])/2)*eyeScale,
        targetY+(y-sourceY)*below+rowShift];
    };
  }
  const lum=(x,y)=>{
    const i=(y*width+x)*4, alpha=data[i+3]/255;
    return 255*(1-alpha)+alpha*(.3*data[i]+.59*data[i+1]+.11*data[i+2]);
  };
  return sites.map(({index,label,pos})=>{
    const anchor=label.endsWith('pupil')&&ref.eyeGuide?.length===2&&eyes.length===2
      ? ref.eyeGuide[eyes.findIndex(eye=>eye.index===index)] : null;
    if (anchor) return {index,...anchor,weight:1,edited:true};
    const detected=supportsAnimeLandmarks(ref)?ref.anime?.[animePoints.get(label)]:null;
    if (detected?.score>=.35 && detected.x>=0 && detected.x<width && detected.y>=0 && detected.y<height) {
      return {index,x:detected.x,y:detected.y,weight:Math.min(.85,detected.score),detected:true};
    }
    const [x,y]=guidedSeed(pos);
    const rx=Math.max(3,crop.w*.075),ry=Math.max(3,crop.h*.065);
    let best=-Infinity,px=x,py=y,strength=0;
    for(let j=Math.max(1,Math.floor(y-ry));j<=Math.min(height-2,y+ry);j++){
      for(let i=Math.max(1,Math.floor(x-rx));i<=Math.min(width-2,x+rx);i++){
        const contrast=Math.hypot(lum(i+1,j)-lum(i-1,j),lum(i,j+1)-lum(i,j-1));
        const ink=255-lum(i,j);
        const signal=label.includes('pupil')?ink*.85+contrast*.15:contrast*.8+ink*.2;
        const score=signal-100*(((i-x)/rx)**2+((j-y)/ry)**2);
        if(score>best){best=score;px=i;py=j;strength=contrast;}
      }
    }
    return {index,x:px,y:py,weight:Math.min(.85,strength/160)};
  });
}


