import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { exportCharacterPart } from '../src/io/part-export.mjs';
globalThis.FileReader ??= class { async readAsArrayBuffer(blob) { this.result = await blob.arrayBuffer(); this.onloadend(); } };
test('isolated accessory exports without reference geometry or rig', async () => {
 const root=new THREE.Group(),head=new THREE.Bone();head.name='head';head.position.y=1.5;root.add(head);
 const body=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshBasicMaterial());body.name='Reference body';body.userData.partSlot='body';root.add(body);
 const part=new THREE.Mesh(new THREE.BoxGeometry(.1,.1,.1),new THREE.MeshBasicMaterial());part.name='Artist accessory';part.position.set(.074,1.606,.064);part.userData.partSlot='accessory';root.add(part);
 const bytes=await exportCharacterPart({root,bones:{head}},'accessory',{credits:[{copyright:'Artist'}]});
 const result=await new GLTFLoader().parseAsync(bytes,'');let names=[];result.scene.traverse(o=>names.push(o.name));
 assert.ok(names.includes('Artist_accessory'));assert.ok(!names.includes('Reference_body'));assert.ok(!names.includes('head'));assert.equal(body.visible,true);
});
test('head bakes identity while retaining expression target',async()=>{
 const root=new THREE.Group(),head=new THREE.Bone();head.position.y=1.5;root.add(head);
 const geo=new THREE.BoxGeometry(.1,.1,.1), count=geo.attributes.position.count;
 const delta=new THREE.Float32BufferAttribute(new Float32Array(count*3),3);delta.name='jawTaper';for(let i=0;i<count;i++)delta.setX(i,.02);
 const blink=new THREE.Float32BufferAttribute(new Float32Array(count*3),3);blink.name='blink';for(let i=0;i<count;i++)blink.setY(i,-.01);
 geo.morphAttributes.position=[delta,blink];geo.morphTargetsRelative=true;
 const mesh=new THREE.Mesh(geo,new THREE.MeshBasicMaterial());mesh.userData.partSlot='head';mesh.position.y=1.5;mesh.morphTargetInfluences[0]=1;root.add(mesh);
 const data=await exportCharacterPart({root,bones:{head}},'head');const result=await new GLTFLoader().parseAsync(data,'');let out;result.scene.traverse(o=>{if(o.isMesh)out=o});
 assert.ok(out.morphTargetDictionary.blink!==undefined);assert.equal(out.morphTargetDictionary.jawTaper,undefined);assert.ok(Math.abs(out.geometry.attributes.position.getX(0)-.07)<1e-5);
});

test('custom expression normals survive and temple pivot controls origin',async()=>{
 const root=new THREE.Group(),head=new THREE.Bone();root.add(head);
 const geo=new THREE.BoxGeometry(.1,.1,.1), count=geo.attributes.position.count;
 const pos=new THREE.Float32BufferAttribute(new Float32Array(count*3),3);pos.name='surprise';
 const normal=new THREE.Float32BufferAttribute(new Float32Array(count*3),3);normal.name='surprise';normal.setX(0,.2);
 geo.morphAttributes.position=[pos];geo.morphAttributes.normal=[normal];geo.morphTargetsRelative=true;
 const mesh=new THREE.Mesh(geo,new THREE.MeshStandardMaterial());mesh.userData.partSlot='accessory';mesh.position.set(.3,.4,.5);root.add(mesh);
 const data=await exportCharacterPart({root,bones:{head}},'accessory',{templePivot:[.3,.4,.5]});
 const gltf=await new GLTFLoader().parseAsync(data,'');let out;gltf.scene.traverse(o=>{if(o.isMesh)out=o});
 assert.ok(out.morphTargetDictionary.surprise!==undefined);assert.ok(Math.abs(out.geometry.attributes.position.getX(0)-.05)<1e-5);
 assert.ok(Math.abs(out.geometry.morphAttributes.normal[0].getX(0)-.2)<1e-5);
});
