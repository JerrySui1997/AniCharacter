/** Store bounded, lossless RGB samples alongside their original editing parameters. */
export function captureIris(width,height,data,paint){
  let rgb='';
  const fallback=[1,3,5].map(i=>parseInt(paint.irisColor.slice(i,i+2),16));
  for(let i=0;i<data.length;i+=4){
    const a=data[i+3]/255;
    rgb+=String.fromCharCode(...fallback.map((c,k)=>Math.round(data[i+k]*a+c*(1-a))));
  }
  return {width,height,rgb:btoa(rgb),base: [paint.irisColor,paint.rimColor,paint.pupilColor],pupil:paint.pupilScale};
}

export function validIrisArtwork(a){
  return a && [a.width,a.height].every(n=>Number.isInteger(n)&&n>=1&&n<=384) &&
    typeof a.rgb==='string' && a.rgb.length===a.width*a.height*4 && /^[A-Za-z0-9+/]+$/.test(a.rgb) &&
    Array.isArray(a.base)&&a.base.length===3&&a.base.every(c=>/^#[0-9a-f]{6}$/i.test(c)) &&
    Number.isFinite(a.pupil)&&a.pupil>=.1&&a.pupil<=.86;
}

/** Warp the source disk around the edited pupil boundary and bilinearly sample its paint. */
export function artworkSampler(art,paint){
  const bytes=atob(art.rgb),{width,height}=art;
  const delta=[paint.irisColor,paint.rimColor,paint.pupilColor].map((c,j)=>
    [1,3,5].map(k=>parseInt(c.slice(k,k+2),16)-parseInt(art.base[j].slice(k,k+2),16)));
  const out=[0,0,0];
  return (u,v,boundary,rim)=>{
    const r=Math.hypot(u,v);
    const srcR=r<boundary?r*art.pupil/Math.max(.0001,boundary):
      art.pupil+(r-boundary)*(1-art.pupil)/Math.max(.0001,1-boundary);
    const scale=r?srcR/r:0;
    const x=Math.min(width-1,Math.max(0,(u*scale+1)*width/2-.5));
    const y=Math.min(height-1,Math.max(0,(v*scale+1)*height/2-.5));
    const i=Math.floor(x),j=Math.floor(y),fx=x-i,fy=y-j;
    const a=(j*width+i)*3,b=a+(i+1<width?3:0),step=j+1<height?width*3:0;
    const pupil=Math.max(0,Math.min(1,(art.pupil-srcR)*20+.5));
    for(let k=0;k<3;k++){
      const top=bytes.charCodeAt(a+k)*(1-fx)+bytes.charCodeAt(b+k)*fx;
      const bottom=bytes.charCodeAt(a+step+k)*(1-fx)+bytes.charCodeAt(b+step+k)*fx;
      out[k]=top*(1-fy)+bottom*fy+delta[0][k]*(1-pupil)*(1-rim)+delta[1][k]*rim+delta[2][k]*pupil;
    }
    return out;
  };
}
