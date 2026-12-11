import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createMmdAvatar } from '../src/mmd/avatar.mjs';

test('avatar skeleton inverses are independent of template and other instances',()=>{
 const scene=new THREE.Group(), head=new THREE.Bone(), shoulder=new THREE.Bone();
 head.name='head';head.position.set(0,1.521,-.019);shoulder.name='leftShoulder';shoulder.position.set(.15,1.3,0);scene.add(head,shoulder);
 const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute([0,0,0, .1,0,0, 0,.1,0],3));geometry.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(new Uint16Array(12),4));geometry.setAttribute('skinWeight',new THREE.Float32BufferAttribute([1,0,0,0,1,0,0,0,1,0,0,0],4));
 const mesh=new THREE.SkinnedMesh(geometry,new THREE.MeshStandardMaterial());mesh.name='Face';scene.add(mesh);scene.updateMatrixWorld(true);const original=new THREE.Skeleton([head,shoulder]);mesh.bind(original,new THREE.Matrix4());
 const before=original.boneInverses.map(m=>m.clone());
 const first=createMmdAvatar({shoulders:.5,hair:'sweep'}, {scene});
 const firstBefore=first.skeleton.boneInverses.map(m=>m.clone());
 const second=createMmdAvatar({shoulders:1,hair:'sweep'}, {scene});
 assert.notStrictEqual(first.skeleton,second.skeleton);
 assert.notStrictEqual(first.skeleton.boneInverses,original.boneInverses);
 for(let i=0;i<before.length;i++){assert.deepEqual(original.boneInverses[i].elements,before[i].elements);assert.deepEqual(first.skeleton.boneInverses[i].elements,firstBefore[i].elements);}
 assert.notDeepEqual(second.skeleton.boneInverses[1].elements,firstBefore[1].elements);
 assert.equal(first.root.getObjectByName('Face').userData.partSlot,'head');
 first.dispose();second.dispose();geometry.dispose();mesh.material.dispose();original.dispose();
});
