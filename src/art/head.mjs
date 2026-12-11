import * as THREE from 'three';

const NAMES = ['blink','happy','aa','jawTaper','eyeScale','browTilt','pupilSize'];
const rows = [
  // Height, half-width, depth toward the face, depth toward the back of the head.
  [.000,.015,.048,.035], [.011,.038,.074,.062], [.036,.069,.090,.080],
  [.065,.092,.098,.094], [.098,.109,.103,.104], [.132,.121,.104,.111],
  [.166,.125,.101,.115], [.201,.125,.098,.116], [.239,.122,.095,.109],
  [.272,.109,.087,.099], [.295,.084,.070,.081], [.313,.046,.041,.046], [.319,.005,.005,.005],
];
const clamp = THREE.MathUtils.clamp;
const mix = THREE.MathUtils.lerp;
const PI = Math.PI;
const square = x => x*x;
const gauss = (x,y,cx,cy,sx,sy) => Math.exp(-square((x-cx)/sx)-square((y-cy)/sy));
const color = value => new THREE.Color(value);

function sectionAt(y) {
  const end = rows.findIndex(row => row[0] >= y);
  if(end <= 0) return end===0 ? rows[0] : rows.at(-1);
  const a=rows[end-1], b=rows[end], span=b[0]-a[0], t=(y-a[0])/span;
  const left=rows[Math.max(0,end-2)], right=rows[Math.min(rows.length-1,end+1)];
  const smooth=k=>{
    const m0=(b[k]-left[k])/(b[0]-left[0])*span, m1=(right[k]-a[k])/(right[0]-a[0])*span;
    return (2*t**3-3*t*t+1)*a[k]+(t**3-2*t*t+t)*m0+(-2*t**3+3*t*t)*b[k]+(t**3-t*t)*m1;
  };
  return [y,smooth(1),smooth(2),smooth(3)];
}
function relief(x,y) {
  return .012*gauss(x,y,0,.121,.015,.014) + .007*gauss(x,y,0,.144,.011,.028)
    + .0025*gauss(x,y,0,.063,.033,.020) + .003*gauss(Math.abs(x),y,.077,.123,.027,.024)
    - .0025*gauss(Math.abs(x),y,.054,.162,.027,.018);
}
function frontZ(x,y) {
  const [,w,d]=sectionAt(y);
  const c=Math.sqrt(Math.max(0,1-square(x/w)));
  return d*Math.pow(c,.72)+relief(x,y)*c;
}
function identityWeights(p={}) {
  return {
    jawTaper:clamp(.68*(p.jaw??.5)+(p.head==='angular'?.31:0),0,1),
    eyeScale:p.eyeSize??.5, browTilt:p.browTilt??.5, pupilSize:p.pupilSize??.5
  };
}
export { identityWeights };

/** Accumulate color and shape deltas together so each painted eye layer follows its lid. */
function geometryBuilder() {
  const vertices=[], colors=[], faces=[], deltas=Object.fromEntries(NAMES.map(n=>[n,[]]));
  function vertex(x,y,z,pigment,shapes={}) {
    vertices.push(x,y,z);
    colors.push(pigment.r,pigment.g,pigment.b);
    for(const name of NAMES)deltas[name].push(...(shapes[name]??[0,0,0]));
    return vertices.length/3-1;
  }
  function finish(name,group,{lit=false}={}) {
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
    geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
    geometry.setIndex(faces);
    geometry.computeVertexNormals();
    // Collapsed surface ends still need a valid glTF normal.
    const normals=geometry.attributes.normal;
    for(let i=0;i<normals.count;i++)
      if(normals.getX(i)**2+normals.getY(i)**2+normals.getZ(i)**2<.1)normals.setXYZ(i,0,0,1);
    geometry.morphTargetsRelative=true;
    geometry.morphAttributes.position=NAMES.map(n=>{
      const a=new THREE.Float32BufferAttribute(deltas[n],3);a.name=n;return a;
    });
    const material=lit
      ? new THREE.MeshStandardMaterial({color:0xffffff,vertexColors:true,roughness:.93})
      : new THREE.MeshBasicMaterial({color:0xffffff,vertexColors:true,side:THREE.DoubleSide,toneMapped:false});
    material.name=name+' pigment';
    const mesh=new THREE.Mesh(geometry,material);
    mesh.name=name;
    group.add(mesh);
    return mesh;
  }
  return {vertex, faces, finish};
}
function skinMesh(group,skin) {
  const g=geometryBuilder(), around=88, layers=58;
  const blush=color('#df7682'), lip=color('#bd687d'), shade=skin.clone().lerp(color('#ae7386'),.52);
  for(let j=0;j<=layers;j++){
    const y=.319*j/layers;
    const [,w,front,back]=sectionAt(y);
    for(let k=0;k<around;k++){
      const t=2*PI*k/around, c=Math.cos(t), x=w*Math.sin(t);
      const z=c>=0?front*Math.pow(c,.72)+relief(x,y)*c:back*c;
      const f=Math.max(0,c);
      const pink=.36*gauss(Math.abs(x),y,.077,.126,.030,.014)+.14*gauss(x,y,0,.12,.014,.011);
      const modeling=.32*(1-f)**1.4+.16*clamp((.060-y)/.060,0,1)+.15*gauss(x,y,-.009,.118,.008,.007);
      const pigment=skin.clone().lerp(shade,modeling).lerp(blush,pink*f).lerp(lip,.11*f*gauss(x,y,0,.069,.025,.008));
      const jaw=.24*Math.pow(clamp((.147-y)/.147,0,1),.90);
      g.vertex(x,y,z,pigment,{
        jawTaper:[-x*jaw,-.006*clamp((.105-y)/.105,0,1),-.003*f*jaw],
        happy:[0,.0017*f*gauss(Math.abs(x),y,.07,.13,.035,.022),0],
        aa:[0,-.0024*f*gauss(x,y,0,.036,.057,.036),0]
      });
      if(j<layers){
        const i=j*around+k,q=j*around+(k+1)%around;
        g.faces.push(i,q,i+around,q,q+around,i+around);
      }
    }
  }
  const bottom=g.vertex(0,-.001,0,skin), top=g.vertex(0,.320,0,skin);
  for(let k=0;k<around;k++){
    const q=(k+1)%around;
    g.faces.push(bottom,q,k,top,layers*around+k,layers*around+q);
  }
  return g.finish('Face',group);
}

const X_IN=.0165, X_OUT=.102, EYE_CENTER=.0565;
function eyeU(x){return clamp((Math.abs(x)-X_IN)/(X_OUT-X_IN),0,1);}
function eyeLine(u){
  const arch=Math.sin(PI*clamp(u,0,1));
  return .150+.0035*u+.0024*arch;
}
function lids(u) {
  const arch=Math.pow(Math.max(0,Math.sin(PI*clamp(u,0,1))),.72);
  const mid=eyeLine(u);
  return [mid+.0170*arch*(.96+.08*u),mid-.0146*arch*(1.04-.13*u)];
}
function curvedLayer(group,name,side,sampler,{columns=36,rows=8}={}) {
  const g=geometryBuilder();
  for(let i=0;i<=columns;i++){
    for(let j=0;j<=rows;j++){
      const s=sampler(i/columns,j/rows);
      const u=eyeU(s.x),x=side*s.x,y=s.y;
      const dx=side*(s.x-EYE_CENTER)*.21;
      const closed=eyeLine(u)+(s.lidOffset??0);
      const lift=.0038*Math.sin(PI*u);
      const z=frontZ(x,y)+s.offset;
      const deltaZ=(newX,newY)=>frontZ(newX,newY)-frontZ(x,y);
      const shapes={
        blink:[0,closed-y,deltaZ(x,closed)],
        happy:[0,lift,deltaZ(x,y+lift)],
        eyeScale:[dx,0,deltaZ(x+dx,y)],
      };
      if(s.pupil){const d=side*(s.x-EYE_CENTER)*.78;shapes.pupilSize=[d,0,deltaZ(x+d,y)];}
      g.vertex(x,y,z,s.pigment,shapes);
      if(i<columns&&j<rows){
        const a=i*(rows+1)+j,b=a+rows+1;
        g.faces.push(a,b,a+1,b,b+1,a+1);
      }
    }
  }
  return g.finish(name,group);
}
function drawEye(group,side,eyeColor,hairColor){
  const white=color('#fff8f3'), shadow=color('#cfb8c4');
  const ink=color('#29202f').lerp(hairColor,.20);
  curvedLayer(group,'Eye white',side,(u,v)=>{
    const [top,bottom]=lids(u);
    return {x:mix(X_IN,X_OUT,u),y:mix(bottom,top,v),offset:.0026,pigment:white.clone().lerp(shadow,.40*v**4)};
  });
  function oval(name,cx,cy,rx,ry,offset,painter,pupil=false){
    return curvedLayer(group,name,side,(u,v)=>{
      const nx=(u*2-1)*.999, x=cx+rx*nx;
      const h=Math.sqrt(1-nx*nx);
      const [lidTop,lidBottom]=lids(eyeU(x));
      const low=Math.max(cy-ry*h,lidBottom+.00035),high=Math.min(cy+ry*h,lidTop-.00035);
      const y=mix(low,Math.max(low,high),v),ny=(y-cy)/ry;
      return {x,y,offset,pigment:painter(nx,ny),pupil};
    },{columns:40,rows:14});
  }
  const darkIris=eyeColor.clone().lerp(color('#151629'),.68);
  const glow=eyeColor.clone().lerp(color('#ffe6c5'),.52);
  oval('Iris',EYE_CENTER,.1538,.0224,.0228,.00325,(x,y)=>{
    const r=Math.sqrt(x*x+y*y);
    const band=clamp(.47-y*.53,0,1);
    const c=darkIris.clone().lerp(eyeColor,band*.97);
    const spokes=.5+.5*Math.cos(Math.atan2(y,x)*27);
    c.lerp(glow,clamp(-y*.75,0,.62)*(.60+.40*spokes));
    c.lerp(darkIris,clamp((r-.80)/.16,0,1));
    return c;
  });
  const pupil=color('#251f32').lerp(eyeColor,.07);
  oval('Pupil',EYE_CENTER,.1545,.0070,.011,.00390,()=>pupil,true);
  oval('Highlight',EYE_CENTER-.006*side,.1635,.0046,.0041,.0046,()=>color('#fffdf5'));
  oval('Iris gleam',EYE_CENTER+.008*side,.145,.0026,.0019,.00455,()=>glow.clone().lerp(white,.68));

  curvedLayer(group,'Upper lid',side,(u,v)=>{
    const x=mix(X_IN-.0007,X_OUT+.008,u);
    const t=eyeU(x), extension=clamp((x-X_OUT)/.008,0,1);
    const [upper]=lids(t);
    const weight=(.0007+.0037*Math.pow(Math.sin(PI*t*.84),.75))*(1-extension);
    const wing=.0058*extension;
    return {x,y:upper+wing+weight*(v-.1),lidOffset:wing+weight*(v-.1),offset:.0051,pigment:ink};
  },{columns:48,rows:3});
  curvedLayer(group,'Lower lash',side,(u,v)=>{
    const t=.65+.33*u,x=mix(X_IN,X_OUT,t);
    const lower=lids(t)[1],thick=.0011*Math.sin(PI*u);
    return {x,y:lower-thick*v,lidOffset:-thick*v,offset:.0034,pigment:ink.clone().lerp(color('#c58a8a'),.42)};
  },{columns:18,rows:2});
  const brow=geometryBuilder();
  for(let i=0;i<=28;i++){
    const t=i/28,x=side*mix(.025,.094,t),base=.190+.0055*Math.sin(PI*t)-.0015*t;
    const thick=.0007+.0045*Math.pow(Math.sin(PI*(.05+.94*t)),.67)*(1-t*.44);
    for(let k=0;k<2;k++){
      const y=base+thick*k,z=frontZ(x,y)+.002;
      const dy=(t-.40)*.012;
      brow.vertex(x,y,z,ink.clone().lerp(hairColor,.45),{browTilt:[0,dy,frontZ(x,y+dy)-frontZ(x,y)],happy:[0,.0022,0]});
    }
    if(i<28){const a=i*2;brow.faces.push(a,a+2,a+1,a+2,a+3,a+1);}
  }
  brow.finish('Brow',group);
}
function mouthMesh(group) {
  const g=geometryBuilder(), upperInk=color('#8c434e'), lowerInk=color('#ae6067');
  for(let i=0;i<=36;i++){
    const u=i/36,x=(u-.5)*.047,arch=Math.sin(PI*u);
    const mid=.0678+.0015*(1-arch);
    for(let j=0;j<=5;j++){
      const v=j/5,y=mid+(v-.5)*(.0013+.0008*arch)*arch;
      const smile=(1-arch)*.0080+.00035*arch;
      const jawOpen=(-.0128*(1-v)+.0037*v)*arch;
      g.vertex(x,y,frontZ(x,y)+.0021,lowerInk.clone().lerp(upperInk,v),{
        happy:[x*.11,smile,frontZ(x*1.11,y+smile)-frontZ(x,y)],
        aa:[-x*.17,jawOpen,frontZ(x*.83,y+jawOpen)-frontZ(x,y)],
        jawTaper:[-x*.041,0,.00015]
      });
      if(i<36&&j<5){const a=i*6+j,b=a+6;g.faces.push(a,b,a+1,b,b+1,a+1);}
    }
  }
  g.finish('Mouth',group);
}
export function buildHead(p={}) {
  const group=new THREE.Group();
  group.name='Head';
  const skin=color(p.skinColor??'#f2c5b5'),hair=color(p.hairColor??'#43293d'),ink=color(p.eyeColor??'#a45f70');
  skinMesh(group,skin);
  for(const side of [-1,1]){
    drawEye(group,side,ink,hair);
    const outer=new THREE.Mesh(new THREE.SphereGeometry(1,20,16),new THREE.MeshStandardMaterial({color:skin,roughness:.94}));
    outer.name='Ear';outer.position.set(side*.117,.146,-.003);outer.scale.set(.016,.029,.017);outer.rotation.z=side*-.18;group.add(outer);
    const inner=new THREE.Mesh(new THREE.SphereGeometry(1,16,12),new THREE.MeshStandardMaterial({color:skin.clone().lerp(color('#ca7c7f'),.44),roughness:.95}));
    inner.name='Ear fold';inner.position.set(side*.127,.146,.002);inner.scale.set(.0078,.017,.0105);group.add(inner);
  }
  mouthMesh(group);
  return group;
}

