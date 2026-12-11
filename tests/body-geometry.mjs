import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildBody } from '../src/art/body.mjs';
import { rigDefinition } from '../src/art/rig.mjs';
for (const shoulders of [0,1]) {
 const body=buildBody({shoulders,outfit:'jacket'});
 for (const name of ['Open jacket shell','Pleated skirt','left leg','right leg']) {
  const mesh=body.getObjectByName(name), pos=mesh.geometry.attributes.position, normal=mesh.geometry.attributes.normal;
  let positive=0, total=0;
  for(let i=0;i<pos.count;i++){const y=pos.getY(i), cx=name.endsWith(' leg')?(name.startsWith('left')?.09:-.09):0;const radial=new THREE.Vector3(pos.getX(i)-cx,0,pos.getZ(i)); const n=new THREE.Vector3(normal.getX(i),0,normal.getZ(i));if(radial.lengthSq()>1e-8){positive+=radial.dot(n)>0?1:0;total++;}}
  assert.ok(positive/total>.95,`${name} exterior normals`);
 }
 for(const side of ['left','right']) {
  const sleeve=body.getObjectByName(side+' continuous sleeve');
  const bone=rigDefinition(shoulders).find(b=>b.name===side+'UpperArm');
  const w=sleeve.userData.weights(new THREE.Vector3(bone.position[0],1.32,0));
  assert.ok(w.some(([name,value])=>name==='chest'&&value>0));
  assert.ok(w.some(([name,value])=>name===side+'UpperArm'&&value>0));
 }
}
console.log('Body normals and shoulder transition checks passed');

