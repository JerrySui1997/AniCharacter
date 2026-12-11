import * as THREE from 'three';

export function buildBody(p = {}) {
 const group = new THREE.Group(); group.name='Body and wardrobe';
 const mat=(name,color,extra={})=>{const m=new THREE.MeshStandardMaterial({color,roughness:.8,...extra});m.name=name;return m;};
 const skin=mat('Skin',p.skinColor||'#f2c5b5'), dark=mat('Charcoal trim','#252c39'), jacket=mat('Jacket',p.jacketColor||'#40516d'), metal=mat('Hardware',p.hairAccent||'#c9a878',{metalness:.55,roughness:.4});
 const pixels=new Uint8Array(64*64*4); const fabric=p.fabric||'solid';
 for(let y=0;y<64;y++) for(let x=0;x<64;x++){let v=255;if(fabric==='stripe' && x%16<2)v=190;if(fabric==='check' && (x%16<2||y%16<2))v=195;let i=(y*64+x)*4;pixels[i]=pixels[i+1]=pixels[i+2]=v;pixels[i+3]=255;}
 const texture=new THREE.DataTexture(pixels,64,64,THREE.RGBAFormat);texture.colorSpace=THREE.SRGBColorSpace;texture.wrapS=texture.wrapT=THREE.RepeatWrapping;texture.needsUpdate=true;
 const shirt=mat('Shirt '+fabric,p.shirtColor||'#e8e4df',{map:texture});
 const s=((p.shoulders??.5)-.5)*.055;
 function add(name,geo,material,weights){const m=new THREE.Mesh(geo,material);m.name=name;m.userData.partSlot=material===skin?'body':'garment';if(typeof weights==='function')m.userData.weights=weights;else m.userData.bone=weights;group.add(m);return m;}
 function ell(name,x,y,z,sx,sy,sz,material,bone){const m=add(name,new THREE.SphereGeometry(1,16,12),material,bone);m.position.set(x,y,z);m.scale.set(sx,sy,sz);return m;}
 // Ring lofts retain UVs and continuous normals, with an optional front opening.
 function loft(name,rings,material,weights,{start=0,end=Math.PI*2,segments=48,fold=0}={}){const v=[],uv=[],idx=[];for(let j=0;j<rings.length;j++){const [y,rx,rz,cx=0,cz=0]=rings[j];for(let i=0;i<=segments;i++){const a=start+(end-start)*i/segments;const f=1+fold*(i%2?1:-1);v.push(cx+Math.sin(a)*rx*f,y,cz+Math.cos(a)*rz*f);uv.push(i/segments,j/(rings.length-1));}}for(let j=0;j<rings.length-1;j++)for(let i=0;i<segments;i++){let a=j*(segments+1)+i,b=a+segments+1;if(rings[j+1][0]>rings[j][0]) idx.push(a,a+1,b,b,a+1,b+1); else idx.push(a,b,a+1,b,b+1,a+1);}const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(v,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));g.setIndex(idx);g.computeVertexNormals();return add(name,g,material,weights);}
 const torso=v=>{let t=THREE.MathUtils.clamp((v.y-1.02)/.22,0,1);return [['spine',1-t],['chest',t]];};
 const profile=[[.96,.125,.075],[1.02,.13,.076],[1.10,.125,.078],[1.20,.15,.086],[1.28,.165+s*.6,.075],[1.315,.165+s*.6,.067],[1.34,.06,.052]];
 loft('Fitted shirt',profile,shirt,torso);
 for(let i=0;i<4;i++) ell('Shirt button',0,1.08+i*.055,.083,.004,.004,.003,metal,'chest');
 ell('Ribbon knot',0,1.29,.076,.015,.012,.007,metal,'chest');
 for(const sign of [-1,1]) {const bow=ell('Ribbon wing',sign*.028,1.285,.075,.025,.012,.006,dark,'chest');bow.rotation.z=sign*.35;}
 loft('Stand collar',[[1.30,.062,.058],[1.35,.059,.055]],shirt,'chest');
 loft('Neck',[[1.32,.052,.045],[1.36,.045,.041],[1.42,.043,.04],[1.48,.053,.046]],skin,'neck');
 loft('Waist belt',[[.94,.133,.08],[.975,.133,.08]],dark,'hips');ell('Belt buckle',0,.958,.082,.025,.012,.004,metal,'hips');
 loft('Pleated skirt',[[.94,.13,.08],[.88,.147,.10],[.77,.19,.12],[.70,.205,.135]],dark,'hips',{segments:64,fold:.065});
 loft('Skirt hem',[[.70,.205,.135],[.713,.203,.132]],jacket,'hips',{segments:64,fold:.065});
 if(p.outfit==='jacket'){
  const outer=profile.slice(1).map(([y,x,z])=>[y,x+.012,z+.012]);
  loft('Open jacket shell',outer,jacket,torso,{start:.42,end:Math.PI*2-.42});
  loft('Jacket hem',[[1.02,.142,.088],[1.043,.14,.088]],dark,torso,{start:.42,end:Math.PI*2-.42});
  for(const sign of [-1,1]){const a=sign*.42;const line=outer.map(([y,x,z])=>[y,Math.sin(a)*x,Math.cos(a)*z]); const points=line.map(([y,x,z])=>new THREE.Vector3(x,y,z));add('Jacket opening piping',new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points),20,.003,6,false),dark,torso);ell('Pocket welt',sign*.105,1.09,.075,.031,.005,.004,dark,'spine');ell('Pocket fastener',sign*.105,1.09,.08,.004,.004,.003,metal,'spine');}
  ell('Collar button',0,1.315,.062,.004,.004,.003,metal,'chest');
  loft('Jacket collar',[[1.285,.115,.062],[1.34,.084,.064]],dark,'chest',{start:.6,end:Math.PI*2-.6});
 }
 for(const [side,sign] of [['left',1],['right',-1]]){
  const upper=side+'UpperArm',lower=side+'LowerArm',hand=side+'Hand',leg=side+'UpperLeg',shin=side+'LowerLeg',foot=side+'Foot';
  const armWeights=v=>{const x=Math.abs(v.x);let shoulder=THREE.MathUtils.clamp((x-(.10+s))/.12,0,1);let elbow=THREE.MathUtils.clamp((x-(.39+s))/.08,0,1);return [['chest',1-shoulder],[upper,shoulder*(1-elbow)],[lower,shoulder*elbow]];};
  // Rotate a vertical ring loft into a horizontal arm; geometry remains in rest-world coordinates.
  const arm=loft(side+' continuous sleeve',[[.105,.052,.055],[.15,.065,.067],[.19,.065,.066],[.24,.062,.062],[.37,.052,.052],[.428,.049,.049],[.50,.045,.045],[.64,.037,.037]],p.outfit==='jacket'?jacket:skin,armWeights,{segments:24});
  arm.geometry.rotateZ(-sign*Math.PI/2);arm.geometry.translate(sign*s,1.32,0);
  if(p.outfit==='jacket'){const cuff=loft(side+' cuff',[[.62,.04,.04],[.65,.04,.04]],dark,lower,{segments:24});cuff.geometry.rotateZ(-sign*Math.PI/2);cuff.geometry.translate(sign*s,1.32,0);}
  ell(side+' palm',sign*(.68+s),1.32,0,.055,.032,.017,skin,hand);
  for(let i=0;i<4;i++)ell(side+' finger '+i,sign*(.728+s),1.343-i*.015,0,.035,.006,.008,skin,hand);
  ell(side+' thumb',sign*(.68+s),1.284,.006,.026,.009,.009,skin,hand).rotation.z=sign*.55;
  const legWeights=v=>{let t=THREE.MathUtils.clamp((.51-v.y)/.10,0,1);return [[leg,1-t],[shin,t]];};
  loft(side+' leg',[[.84,.07,.07,sign*.085],[.67,.068,.064,sign*.085],[.50,.052,.051,sign*.09],[.46,.051,.05,sign*.09],[.40,.049,.049,sign*.09],[.20,.042,.042,sign*.09]],skin,legWeights,{segments:24});
  loft(side+' boot shaft',[[.075,.052,.065,sign*.09,.025],[.13,.05,.052,sign*.09],[.23,.047,.047,sign*.09],[.39,.055,.055,sign*.09],[.42,.057,.057,sign*.09]],dark,shin,{segments:24});
  ell(side+' boot foot',sign*.09,.065,.047,.058,.065,.106,dark,foot);ell(side+' boot sole',sign*.09,.018,.055,.061,.018,.11,dark,foot);
 }
 return group;
}




