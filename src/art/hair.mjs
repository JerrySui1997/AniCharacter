import * as THREE from 'three';

const PI=Math.PI, clamp=THREE.MathUtils.clamp, mix=THREE.MathUtils.lerp;
const profile=[
  [-.12,.085,.073,.090], [.03,.110,.089,.111], [.095,.137,.111,.130],
  [.155,.142,.119,.137], [.208,.141,.121,.136], [.245,.137,.118,.130],
  [.275,.125,.107,.119], [.298,.108,.094,.103], [.315,.085,.073,.082],
  [.328,.054,.047,.053], [.337,.002,.002,.002]
];
function radii(y) {
  const i=profile.findIndex(r=>r[0]>=y);
  if(i<1)return i<0?profile.at(-1).slice(1):profile[0].slice(1);
  const a=profile[i-1],b=profile[i],t=(y-a[0])/(b[0]-a[0]);
  return [1,2,3].map(k=>mix(a[k],b[k],t));
}
function onScalp(angle,y,offset=0) {
  const [w,f,b]=radii(y),c=Math.cos(angle);
  return new THREE.Vector3((w+offset)*Math.sin(angle),y,(c>=0?f+offset:b+offset)*Math.sign(c)*Math.pow(Math.abs(c),.80));
}
function makeSurface(group,name,rows,cols,sample,material,bone) {
  const pos=[],rgb=[],indices=[];
  for(let i=0;i<=rows;i++)for(let j=0;j<=cols;j++){
    const [p,c]=sample(i/rows,j/cols);
    pos.push(p.x,p.y,p.z);rgb.push(c.r,c.g,c.b);
    if(i<rows&&j<cols){const a=i*(cols+1)+j,b=a+cols+1;indices.push(a,b,a+1,a+1,b,b+1);}
  }
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  g.setAttribute('color',new THREE.Float32BufferAttribute(rgb,3));g.setIndex(indices);g.computeVertexNormals();
  const normal=g.attributes.normal;
  for(let i=0;i<normal.count;i++)if(normal.getX(i)**2+normal.getY(i)**2+normal.getZ(i)**2<.25)normal.setXYZ(i,0,1,0);
  const mesh=new THREE.Mesh(g,material);mesh.name=name;if(bone)mesh.userData.bone=bone;group.add(mesh);
}
function curve(points){return new THREE.CatmullRomCurve3(points.map(p=>new THREE.Vector3(...p)),false,'centripetal');}
function hairColors(p) {
  const base=new THREE.Color(p.hairColor??'#814b67'),accent=new THREE.Color(p.hairAccent??'#e3a9ac');
  const shade=base.clone().lerp(new THREE.Color('#211d39'),.36);
  const shine=base.clone().lerp(accent,.48);
  return (t,u,phase=0)=>{
    const edge=clamp((Math.abs(u)-.63)/.37,0,1);
    const reflection=Math.exp(-((t-.37-.05*Math.sin(u*2.5+phase))**2)/.010);
    const filament=Math.max(0,1-Math.abs(u+.26+.09*Math.sin(t*7+phase))/.08);
    return base.clone().lerp(shade,.13+edge*.52+.24*t*t)
      .lerp(shine,reflection*(.28+.35*(1-edge))+.35*filament*Math.sin(PI*t));
  };
}
function cap(group,style,tone,mat) {
  makeSurface(group,'Fitted scalp cap',32,84,(t,v)=>{
    const a=(v-.5)*2*PI,c=Math.cos(a);
    const rear=style==='bob'?.031:style==='crop'?.092:.071;
    const sides=style==='bob'?.082:style==='crop'?.152:.125;
    const bottom=c>=0?mix(sides,.225,Math.pow(c,.82)):mix(sides,rear,-c);
    const y=mix(.3367,bottom,t);
    const groove=.00072*Math.cos(a*25+.7*t);
    return [onScalp(a,y,groove),tone(t,Math.sin(a*17+t*.8)*.8,a)];
  },mat);
}
/** A curved section follows the actual scalp, keeping the roots and sheen together. */
function lock(group,name,guide,halfAngle,tone,mat,phase,bone) {
  const spline=curve(guide);
  makeSurface(group,name,27,14,(t,v)=>{
    const s=spline.getPoint(t),u=v*2-1;
    const taper=Math.max(.008,Math.pow(1-t,.59))*(.44+.83*Math.sin(PI*Math.pow(t,.75)));
    const angle=s.x+u*halfAngle*taper;
    const depth=s.z+(1-u*u)*(.004+.004*Math.sin(PI*t))*Math.min(1,(1-t)*8);
    return [onScalp(angle,s.y,depth),tone(t,u,phase)];
  },mat,bone);
}
function looseLock(group,name,guide,width,thickness,tone,mat,phase,bone) {
  const spline=curve(guide);
  makeSurface(group,name,27,14,(t,v)=>{
    const p=spline.getPoint(t),tangent=spline.getTangent(t);
    let across=new THREE.Vector3().crossVectors(new THREE.Vector3(0,0,1),tangent);
    if(across.lengthSq()<.01)across.set(1,0,0);else across.normalize();
    const normal=new THREE.Vector3().crossVectors(tangent,across).normalize();
    const a=v*2*PI, taper=Math.max(.008,Math.pow(1-t,.55))*(.63+.64*Math.sin(PI*t));
    p.addScaledVector(across,Math.cos(a)*width*taper).addScaledVector(normal,Math.sin(a)*thickness*taper);
    return [p,tone(t,Math.cos(a),phase)];
  },mat,bone);
}
const fringes={
  // Root angle, root height, arc midpoint, free end angle, end height and angular half-width.
  sweep:[[-.62,.307,-.94,-1.19,.140,.42],[-.59,.317,-.69,-.89,.180,.48],
    [-.52,.325,-.32,-.44,.198,.53],[-.43,.328,.01,.31,.164,.51],
    [-.33,.329,.25,.63,.190,.48],[-.20,.329,.55,.90,.160,.51],
    [-.08,.323,.79,1.17,.124,.46],[.12,.317,.96,1.40,.107,.45]],
  bob:[[-.47,.315,-.78,-1.16,.086,.48],[-.37,.321,-.64,-.85,.167,.48],
    [-.30,.326,-.36,-.46,.189,.52],[-.18,.329,-.10,-.18,.181,.50],
    [-.05,.331,.14,.20,.190,.49],[.09,.327,.40,.60,.183,.50],
    [.18,.324,.62,.88,.153,.48],[.39,.314,.92,1.19,.086,.46]],
  crop:[[.32,.317,-.33,-1.12,.158,.48],[.43,.322,-.19,-.82,.181,.53],
    [.50,.327,.02,-.51,.171,.49],[.54,.326,.27,-.13,.193,.52],
    [.59,.323,.43,.20,.196,.45],[.63,.320,.64,.57,.206,.43],
    [.72,.313,.87,.98,.170,.45],[.91,.302,1.08,1.25,.145,.41]]
};
export function buildHair(p={}) {
  const group=new THREE.Group();group.name='Hair';
  const style=p.hair??'sweep',tone=hairColors(p);
  const mat=new THREE.MeshBasicMaterial({vertexColors:true,side:THREE.DoubleSide,toneMapped:false});
  mat.name='Painted hair locks';
  cap(group,style,tone,mat);
  for(const sign of [-1,1]){
    for(let k=0;k<5;k++){
      const end=style==='bob'?.028+.009*(k%3):style==='crop'?.110+.015*(k%3):.075+.010*(k%3);
      const a=sign*(1.32+k*.31);
      lock(group,'Outer hair layer '+sign+' '+k,[[a*.52,.320,.001],[a*.81,.275,.0025],[a,.193,.002],[a+sign*.12,end,.0005]],.40,tone,mat,k*.9);
    }
    const end=style==='bob'?.033:style==='crop'?.128:.084;
    lock(group,'Face framing lock',[[sign*.68,.305,.004],[sign*1.06,.253,.004],
      [sign*1.25,.169,.006],[sign*1.03,end,.005]],.33,tone,mat,sign*1.4,sign>0?'hairLeft':'hairRight');
  }
  fringes[style].forEach(([a,y,mid,end,tip,width],i)=>{
    if(i===3)tip-=((p.fringe??.5)-.5)*.064;
    const above=mid*.60+a*.40;
    lock(group,i===3?'Leading fringe lock':'Fringe lock '+i,[[a,y,.002],[above,.289+i%2*.004,.0045+i%2*.001],
      [mid,.251+.006*Math.sin(i),.0068+i%3*.001],[end,tip,.009+i%2*.001]],width,tone,mat,i*.83);
  });
  if(style==='sweep'){
    const tie=new THREE.Mesh(new THREE.SphereGeometry(1,20,12),new THREE.MeshStandardMaterial({color:p.hairAccent??'#cf9bab',roughness:.65}));
    tie.name='Ponytail wrap';tie.position.set(.110,.264,-.071);tie.scale.set(.034,.029,.037);group.add(tie);
    for(let k=-2;k<=2;k++){
      const x=k*.012;
      looseLock(group,'Side ponytail '+k,[[.108+x*.3,.27,-.066],[.169+x*.85,.259,-.090],
        [.187+x,.172,-.097+k*.003],[.160+x,.059,-.105+k*.004],[.196+x*.8,-.035-Math.cos(k)*.042,-.088]],
      .023,.015,tone,mat,k*.76,'hairLeft');
    }
  }
  looseLock(group,'Crown flyaway',[[-.025,.322,-.006],[-.039,.345,-.017],[.002,.355,-.013],[.028,.339,-.008]],
    .006,.0035,tone,mat,.4);
  return group;
}

