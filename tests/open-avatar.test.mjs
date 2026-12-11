import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createOpenAvatar } from '../src/open/avatar.mjs';
test('instances own their skeleton and geometry',()=>{
 const scene=new THREE.Group(), head=new THREE.Bone(); head.name='head'; scene.add(head);
 const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute([0,0,0,1,0,0,0,1,0],3));g.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(new Uint16Array(12),4));g.setAttribute('skinWeight',new THREE.Float32BufferAttribute([1,0,0,0,1,0,0,0,1,0,0,0],4));
 const m=new THREE.SkinnedMesh(g,new THREE.MeshStandardMaterial());m.name='Face';scene.add(m);scene.updateMatrixWorld(true);m.bind(new THREE.Skeleton([head]));
 const a=createOpenAvatar({}, {scene}),b=createOpenAvatar({}, {scene});
 assert.notEqual(a.skeleton,b.skeleton);assert.notEqual(a.root.getObjectByName('Face').geometry,g);assert.equal(a.root.getObjectByName('Face').userData.partSlot,'head');a.dispose();b.dispose();
});

test('preview preserves source rest rotation and changes expression independently',()=>{
 const scene=new THREE.Group(),head=new THREE.Bone();head.name='head';head.rotation.x=.2;scene.add(head);
 const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute([0,0,0,1,0,0,0,1,0],3));g.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(new Uint16Array(12),4));g.setAttribute('skinWeight',new THREE.Float32BufferAttribute([1,0,0,0,1,0,0,0,1,0,0,0],4));
 g.morphAttributes.position=[new THREE.Float32BufferAttribute([0,0,0,0,0,0,0,0,0],3)];const m=new THREE.SkinnedMesh(g,new THREE.MeshStandardMaterial());m.name='Face';m.morphTargetDictionary={blink:0};scene.add(m);scene.updateMatrixWorld(true);m.bind(new THREE.Skeleton([head]));
 const a=createOpenAvatar({}, {scene});a.preview('rest',{blink:.7});assert.equal(a.root.getObjectByName('Face').morphTargetInfluences[0],.7);assert.ok(Math.abs(a.bones.head.rotation.x-.2)<1e-5);a.dispose();
});

test('converted Eden supports independent posing and source surface tagging',async t=>{
 const {readFileSync,existsSync}=await import('node:fs');const path='.cache/open/base.glb';if(!existsSync(path))return t.skip('converted local pack unavailable');
 const src=readFileSync(path),length=src.readUInt32LE(12),json=JSON.parse(src.subarray(20,20+length));
 // Keep the source geometry, rig and morphs while omitting browser-only image decoding.
 for(const m of json.materials??[])if(m.pbrMetallicRoughness)delete m.pbrMetallicRoughness.baseColorTexture;
 delete json.images;delete json.textures;delete json.samplers;
 const encoded=Buffer.from(JSON.stringify(json)),padding=(4-encoded.length%4)%4,j=Buffer.concat([encoded,Buffer.alloc(padding,32)]),bin=src.subarray(20+length),out=Buffer.alloc(20+j.length+bin.length);
 src.copy(out,0,0,12);out.writeUInt32LE(out.length,8);out.writeUInt32LE(j.length,12);out.writeUInt32LE(0x4e4f534a,16);j.copy(out,20);bin.copy(out,20+j.length);
 const {loadOpenTemplate}=await import('../src/open/avatar.mjs');const template=await loadOpenTemplate(out),a=createOpenAvatar({shoulders:.5,hair:'sweep'},template),b=createOpenAvatar({shoulders:.8,hair:'crop'},template);
 b.root.traverse(m=>{if(m.isMesh){for(const morph of m.geometry.morphAttributes.position??[])for(let i=0;i<morph.count;i++)assert.ok(Number.isFinite(morph.getX(i))&&Number.isFinite(morph.getY(i))&&Number.isFinite(morph.getZ(i)),m.name+' morph '+i);const pos=m.geometry.attributes.position;for(let i=0;i<pos.count;i++)assert.ok(Number.isFinite(pos.getX(i))&&Number.isFinite(pos.getY(i))&&Number.isFinite(pos.getZ(i)),m.name+' nonfinite '+i);}});assert.equal(a.root.getObjectByName('Hair').userData.partSlot,'hair');assert.equal(a.root.getObjectByName('Top').userData.partSlot,'garment');assert.notEqual(a.skeleton,b.skeleton);const hairA=a.root.getObjectByName('Hair').geometry.attributes.position,hairB=b.root.getObjectByName('Hair').geometry.attributes.position;assert.ok(Array.from({length:hairA.count},(_,i)=>Math.abs(hairA.getY(i)-hairB.getY(i))).some(x=>x>0.001),'crop alters source hair geometry');
 const fit=createOpenAvatar({outfit:'shirt'},template);const topA=a.root.getObjectByName('Top').geometry.attributes.position,topB=fit.root.getObjectByName('Top').geometry.attributes.position;assert.ok(Array.from({length:topA.count},(_,i)=>Math.abs(topA.getX(i)-topB.getX(i))).some(x=>x>.0001),'close fit changes torso geometry');fit.dispose();const source=a.root.getObjectByName('Face');const rest=a.bones.leftUpperArm.quaternion.clone();a.preview('rest');assert.ok(a.bones.leftUpperArm.quaternion.angleTo(rest)<1e-6);assert.ok(source.morphTargetDictionary.blink!==undefined);a.preview('raised',{blink:.8});assert.equal(source.morphTargetInfluences[source.morphTargetDictionary.blink],.8);assert.ok(a.triangles>1000);a.dispose();b.dispose();
});

test('converted Eden can mount a canonical fitted garment',async t=>{
 const {readFileSync,existsSync}=await import('node:fs');if(!existsSync('.cache/open/base.glb'))return t.skip('local pack unavailable');
 const src=readFileSync('.cache/open/base.glb'),n=src.readUInt32LE(12),json=JSON.parse(src.subarray(20,20+n));for(const m of json.materials??[])if(m.pbrMetallicRoughness)delete m.pbrMetallicRoughness.baseColorTexture;delete json.images;delete json.textures;delete json.samplers;const j0=Buffer.from(JSON.stringify(json)),j=Buffer.concat([j0,Buffer.alloc((4-j0.length%4)%4,32)]),bin=src.subarray(20+n),out=Buffer.alloc(20+j.length+bin.length);src.copy(out,0,0,12);out.writeUInt32LE(out.length,8);out.writeUInt32LE(j.length,12);out.writeUInt32LE(0x4e4f534a,16);j.copy(out,20);bin.copy(out,20+j.length);
 const {loadOpenTemplate}=await import('../src/open/avatar.mjs'),{rigDefinition}=await import('../src/art/rig.mjs');const template=await loadOpenTemplate(out);
 const group=new THREE.Group(),joints=['hips','leftShoulder','leftUpperArm'].map(name=>{const bone=new THREE.Bone();bone.name=name;bone.position.fromArray(rigDefinition().find(x=>x.name===name).position);group.add(bone);return bone;});const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute([0,1,0,.1,1,0,0,1.1,0],3));g.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(new Uint16Array(12),4));g.setAttribute('skinWeight',new THREE.Float32BufferAttribute([1,0,0,0,1,0,0,0,1,0,0,0],4));const mesh=new THREE.SkinnedMesh(g,new THREE.MeshStandardMaterial());group.add(mesh);group.updateMatrixWorld(true);mesh.bind(new THREE.Skeleton(joints));group.userData.fullOutfit=true;
 const avatar=createOpenAvatar({customGarment:'test'},template,new Map([['test',group]]));assert.equal(avatar.root.getObjectByName('Top').visible,false);assert.equal(avatar.root.getObjectByName('Pants').visible,false);assert.equal(avatar.root.getObjectByName('Shoes').visible,false);avatar.dispose();
});

test('texture tint does not modify template image or share mutable source',async()=>{
 const {tintTexture}=await import('../src/open/materials.mjs');const before=globalThis.document;
 const pixels=new Uint8ClampedArray([120,80,40,127]);const canvas={width:1,height:1,getContext:()=>({drawImage(){},getImageData(){return {data:pixels};},putImageData(){}})};
 globalThis.document={createElement:()=>canvas};try{const originalImage={width:1,height:1},texture=new THREE.Texture(originalImage);const tinted=tintTexture(texture,'#ff0000','#ffffff');assert.notEqual(tinted.source,texture.source);assert.equal(texture.image,originalImage);assert.equal(tinted.image,canvas);assert.equal(pixels[3],127);}finally{if(before===undefined)delete globalThis.document;else globalThis.document=before;}
});

test('Amarillo source assembles with independent skin and blink',async t=>{
 const {readFileSync,existsSync}=await import('node:fs');if(!existsSync('.cache/amarillo/base.glb'))return t.skip('local pack unavailable');
 const src=readFileSync('.cache/amarillo/base.glb'),n=src.readUInt32LE(12),json=JSON.parse(src.subarray(20,20+n));for(const m of json.materials??[])if(m.pbrMetallicRoughness)delete m.pbrMetallicRoughness.baseColorTexture;delete json.images;delete json.textures;delete json.samplers;const j0=Buffer.from(JSON.stringify(json)),j=Buffer.concat([j0,Buffer.alloc((4-j0.length%4)%4,32)]),bin=src.subarray(20+n),out=Buffer.alloc(20+j.length+bin.length);src.copy(out,0,0,12);out.writeUInt32LE(out.length,8);out.writeUInt32LE(j.length,12);out.writeUInt32LE(0x4e4f534a,16);j.copy(out,20);bin.copy(out,20+j.length);
 const {loadOpenTemplate}=await import('../src/open/avatar.mjs'),template=await loadOpenTemplate(out),a=createOpenAvatar({hair:'sweep',outfit:'jacket'},template),b=createOpenAvatar({hair:'crop',outfit:'shirt'},template);
 assert.notEqual(a.skeleton,b.skeleton);const face=a.root.getObjectByName('Face');assert.ok(face.morphTargetDictionary.blink!==undefined);a.preview('relaxed',{blink:.75});assert.equal(face.morphTargetInfluences[face.morphTargetDictionary.blink],.75);b.root.traverse(m=>{if(m.isMesh){const p=m.geometry.attributes.position;for(let i=0;i<p.count;i++)assert.ok(Number.isFinite(p.getX(i))&&Number.isFinite(p.getY(i))&&Number.isFinite(p.getZ(i)),m.name);}});a.dispose();b.dispose();
});

test('Amarillo can mount a canonical fitted garment',async t=>{
 const {readFileSync,existsSync}=await import('node:fs');if(!existsSync('.cache/amarillo/base.glb'))return t.skip('local pack unavailable');
 const src=readFileSync('.cache/amarillo/base.glb'),n=src.readUInt32LE(12),json=JSON.parse(src.subarray(20,20+n));for(const m of json.materials??[])if(m.pbrMetallicRoughness)delete m.pbrMetallicRoughness.baseColorTexture;delete json.images;delete json.textures;delete json.samplers;const j0=Buffer.from(JSON.stringify(json)),j=Buffer.concat([j0,Buffer.alloc((4-j0.length%4)%4,32)]),bin=src.subarray(20+n),out=Buffer.alloc(20+j.length+bin.length);src.copy(out,0,0,12);out.writeUInt32LE(out.length,8);out.writeUInt32LE(j.length,12);out.writeUInt32LE(0x4e4f534a,16);j.copy(out,20);bin.copy(out,20+j.length);
 const {loadOpenTemplate}=await import('../src/open/avatar.mjs'),{rigDefinition}=await import('../src/art/rig.mjs');const template=await loadOpenTemplate(out);
 const group=new THREE.Group(),joints=['hips','leftShoulder','leftUpperArm'].map(name=>{const bone=new THREE.Bone();bone.name=name;bone.position.fromArray(rigDefinition().find(x=>x.name===name).position);group.add(bone);return bone;});const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute([0,1,0,.1,1,0,0,1.1,0],3));g.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(new Uint16Array(12),4));g.setAttribute('skinWeight',new THREE.Float32BufferAttribute([1,0,0,0,1,0,0,0,1,0,0,0],4));const mesh=new THREE.SkinnedMesh(g,new THREE.MeshStandardMaterial());group.add(mesh);group.updateMatrixWorld(true);mesh.bind(new THREE.Skeleton(joints));group.userData.fullOutfit=true;
 const avatar=createOpenAvatar({customGarment:'test'},template,new Map([['test',group]]));assert.equal(avatar.root.getObjectByName('Top').visible,false);assert.equal(avatar.root.getObjectByName('Pants').visible,false);assert.equal(avatar.root.getObjectByName('Shoes').visible,false);avatar.dispose();
});

for(const [label,path] of [['Eden','.cache/open/base.glb'],['Amarillo','.cache/amarillo/base.glb']])test(`${label} full outfit exports and reimports on its source rig`,async t=>{
 const {readFileSync,existsSync}=await import('node:fs');if(!existsSync(path))return t.skip('local pack unavailable');globalThis.FileReader??=class{async readAsArrayBuffer(blob){this.result=await blob.arrayBuffer();this.onloadend();}};
 const src=readFileSync(path),n=src.readUInt32LE(12),json=JSON.parse(src.subarray(20,20+n));for(const m of json.materials??[])if(m.pbrMetallicRoughness)delete m.pbrMetallicRoughness.baseColorTexture;delete json.images;delete json.textures;delete json.samplers;const j0=Buffer.from(JSON.stringify(json)),j=Buffer.concat([j0,Buffer.alloc((4-j0.length%4)%4,32)]),bin=src.subarray(20+n),out=Buffer.alloc(20+j.length+bin.length);src.copy(out,0,0,12);out.writeUInt32LE(out.length,8);out.writeUInt32LE(j.length,12);out.writeUInt32LE(0x4e4f534a,16);j.copy(out,20);bin.copy(out,20+j.length);
 const {loadOpenTemplate}=await import('../src/open/avatar.mjs'),{exportCharacterPart}=await import('../src/io/part-export.mjs'),{loadPart}=await import('../src/io/parts.mjs');const template=await loadOpenTemplate(out),a=createOpenAvatar({},template);const bytes=await exportCharacterPart(a,'garment');const part=await loadPart(bytes,'garment');assert.equal(part.userData.fullOutfit,true);const b=createOpenAvatar({customGarment:'roundtrip'},template,new Map([['roundtrip',part]]));for(const name of ['Top','Pants','Shoes'])assert.equal(b.root.getObjectByName(name).visible,false);a.preview('raised');b.preview('raised');a.root.updateMatrixWorld(true);b.root.updateMatrixWorld(true);for(const name of ['Top','Pants','Shoes']){const srcMesh=a.root.getObjectByName(name),dstMesh=b.root.getObjectByName('Custom Garment').getObjectByName(name);assert.ok(dstMesh,name);for(let i=0;i<Math.min(20,srcMesh.geometry.attributes.position.count);i++){const x=new THREE.Vector3().fromBufferAttribute(srcMesh.geometry.attributes.position,i),y=new THREE.Vector3().fromBufferAttribute(dstMesh.geometry.attributes.position,i);srcMesh.applyBoneTransform(i,x);dstMesh.applyBoneTransform(i,y);x.applyMatrix4(srcMesh.matrixWorld);y.applyMatrix4(dstMesh.matrixWorld);assert.ok(x.distanceTo(y)<.003,name+' mismatch '+x.distanceTo(y));}}a.dispose();b.dispose();
});

test('Hiyori new casts preserve neutral source palette and parse on reload',async()=>{
 const {makeProject,parseProject}=await import('../src/project.mjs');const palette={skinColor:'#ffdeca',eyeColor:'#dd4775',hairColor:'#8e3627',hairAccent:'#a94b32',shirtColor:'#d28720',jacketColor:'#c47b16'};const project=makeProject('hiyori-v1',palette);const a=project.characters[0].appearance;assert.equal(a.base,'hiyori-v1');assert.equal(a.hairColor,palette.hairColor);assert.equal(a.jaw,0);assert.equal(parseProject(JSON.parse(JSON.stringify(project))).characters[0].appearance.base,'hiyori-v1');
});
test('Hiyori inspector does not promise unverified wardrobe or body export',async()=>{
 const {makeProject}=await import('../src/project.mjs'),{inspector}=await import('../src/inspector.mjs');const p=makeProject('hiyori-v1');const c=p.characters[0],templates=new Map([['hiyori-v1',{label:'Hiyori · CC0'}]]);const wardrobe=inspector('wardrobe',p,c,{},templates);assert.doesNotMatch(wardrobe,/Export body|Top fabric|Close fit/);const face=inspector('face',p,c,{},templates);assert.match(face,/>Iris</);
});

test('Hiyori rig poses arms in source world axes and applies expression aliases',async t=>{
 const fs=await import('node:fs');const {loadOpenTemplate}=await import('../src/open/avatar.mjs');
 if(!fs.existsSync('.cache/mmd-quality/sol/hiyori-audition.glb'))return t.skip('local Hiyori audition unavailable');
 const src=fs.readFileSync('.cache/mmd-quality/sol/hiyori-audition.glb'),n=src.readUInt32LE(12),j=JSON.parse(src.subarray(20,20+n));
 for(const m of j.meshes)if(m.weights&&m.extras?.targetNames)for(let i=0;i<m.weights.length;i++)if(['blink','blinkLeft','blinkRight','aa','happy','joy','browTilt','pupilSize','eyeScale','jawTaper'].includes(m.extras.targetNames[i]))m.weights[i]=0;
 for(const mat of j.materials??[])if(mat.pbrMetallicRoughness)delete mat.pbrMetallicRoughness.baseColorTexture;delete j.images;delete j.textures;delete j.samplers;
 let a=Buffer.from(JSON.stringify(j)),v=Buffer.concat([a,Buffer.alloc((4-a.length%4)%4,32)]),bin=src.subarray(20+n),b=Buffer.alloc(20+v.length+bin.length);src.copy(b,0,0,12);b.writeUInt32LE(b.length,8);b.writeUInt32LE(v.length,12);b.writeUInt32LE(0x4e4f534a,16);v.copy(b,20);bin.copy(b,20+v.length);
 const template=await loadOpenTemplate(b);template.baseId='hiyori-v1';const appearance={jaw:0,eyeSize:0,browTilt:0,pupilSize:0,shoulders:.5,hair:'sweep'},avatar=createOpenAvatar(appearance,template);let face;avatar.root.traverse(x=>{if(x.isMesh&&x.userData.surface==='Face')face=x});assert.ok(face);assert.equal(face.userData.partSlot,'head');for(const alias of ['blink','aa','happy','browTilt','pupilSize','eyeScale','jawTaper'])assert.notEqual(face.morphTargetDictionary[alias],undefined);avatar.preview('rest',{});let restY=avatar.bones.leftHand.getWorldPosition(new (await import('three')).Vector3()).y;avatar.preview('relaxed',{});let relaxedY=avatar.bones.leftHand.getWorldPosition(new (await import('three')).Vector3()).y;avatar.preview('raised',{});let raisedY=avatar.bones.leftHand.getWorldPosition(new (await import('three')).Vector3()).y;assert.ok(relaxedY<restY-.08, 'relaxed arms should lower');assert.ok(raisedY>restY+.08, 'raised arms should lift');avatar.preview('rest',{blink:.8,aa:.2});assert.equal(face.morphTargetInfluences[face.morphTargetDictionary.blink],.8);assert.equal(face.morphTargetInfluences[face.morphTargetDictionary.aa],.2);avatar.dispose();
});


