import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { identityWeights } from '../art/head.mjs';
import { setAvatarPose } from '../pose.mjs';
import { bindMeshes, positioned } from '../binding.mjs';
import { bindGarment } from '../io/garment.mjs';
import { acquireMmdTexture } from './materials.mjs';

/** Parse one self-contained source model for reuse by independent avatars. */
export async function loadMmdTemplate(bytes) {
 const data=bytes instanceof ArrayBuffer?bytes:bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
 return new GLTFLoader().parseAsync(data, '');
}

/** Clone source skin and materials without modifying the reusable template. */
export function createMmdAvatar(p, template, library = new Map()) {
 const root=clone(template.scene); root.name='MMD avatar';
 const bones=Object.create(null), meshes=[], ownedGeometry=[], ownedMaterial=[], textureLeases=[];
 const imported=[];
 const cleanup=()=>{
  root.removeFromParent();
  for(const g of ownedGeometry)g.dispose();
  for(const material of ownedMaterial)material.dispose();
  for(const lease of textureLeases)lease.release();
  for(const group of imported)group.traverse(o=>{if(o.geometry)o.geometry.dispose();});
  for(const skel of new Set(meshes.filter(m=>m.isSkinnedMesh).map(m=>m.skeleton)))skel.dispose();
 };
 try {
 root.traverse(o=>{if(o.isBone)bones[o.name]=o;if(o.isMesh){
  o.geometry=o.geometry.clone();ownedGeometry.push(o.geometry);
  o.material=Array.isArray(o.material)?o.material.map(m=>m.clone()):o.material.clone();
  ownedMaterial.push(...[].concat(o.material));o.frustumCulled=false;meshes.push(o);
 }});
 const sourceSkeleton=meshes.find(m=>m.isSkinnedMesh)?.skeleton;
 if(!sourceSkeleton)throw new Error('MMD template has no skinned mesh');
 const skeleton=new THREE.Skeleton(sourceSkeleton.bones,sourceSkeleton.boneInverses.map(m=>m.clone()));
 for(const mesh of meshes)if(mesh.isSkinnedMesh)mesh.bind(skeleton,mesh.bindMatrix.clone());
 const surface=m=>m.userData.surface||m.name;
 const shoulderDelta=((p.shoulders??.5)-.5)*.055;
 // Displace rest vertices according to the existing arm skin weights and move matching joints.
 for(const m of meshes){
  const name=surface(m),g=m.geometry,pos=g.attributes.position,si=g.attributes.skinIndex,sw=g.attributes.skinWeight;
  if(['Face','UpperTeeth','LowerTeeth','Tongue','Mouth','Lashes','Sclera','Brows','Iris'].includes(name))m.userData.partSlot='head';
  else if(['Ponytail','Fringe'].includes(name))m.userData.partSlot='hair';
  else if(name==='Skin')m.userData.partSlot='body';
  else if(['Dress','Lace','Brocade','Trim','Stockings'].includes(name))m.userData.partSlot='garment';
  if(m.isSkinnedMesh&&si&&sw&&shoulderDelta){for(let i=0;i<pos.count;i++){let dx=0;for(let j=0;j<4;j++){const bone=m.skeleton.bones[si.getComponent(i,j)],weight=sw.getComponent(i,j);if(bone?.name.startsWith('left')&&/Shoulder|Arm|Hand/.test(bone.name))dx+=weight*shoulderDelta;if(bone?.name.startsWith('right')&&/Shoulder|Arm|Hand/.test(bone.name))dx-=weight*shoulderDelta;}pos.setX(i,pos.getX(i)+dx);}pos.needsUpdate=true;g.computeVertexNormals();}
  if(name==='Fringe'&&pos){for(let i=0;i<pos.count;i++){const y=pos.getY(i), z=pos.getZ(i);const fade=THREE.MathUtils.smoothstep(1.68-y,0,.12)*THREE.MathUtils.smoothstep(z,-.005,.055);pos.setY(i,y+((p.fringe??.5)-.5)*-.065*fade);}pos.needsUpdate=true;g.computeVertexNormals();}
  if(name==='Ponytail'&&pos&&p.hair!=='sweep'){for(let i=0;i<pos.count;i++){const y=pos.getY(i),z=pos.getZ(i);const free=THREE.MathUtils.smoothstep(1.64-y,0,.10);const target=p.hair==='bob'?1.44:1.57;const factor=p.hair==='bob'?.76:.94;pos.setY(i,y+Math.max(0,target-y)*factor*free);if(p.hair==='crop')pos.setZ(i,z+Math.max(0,-.08-z)*.6*free);}pos.needsUpdate=true;g.computeVertexNormals();}

  if(p.customHead&&['Face','UpperTeeth','LowerTeeth','Tongue','Mouth','Lashes','Sclera','Brows','Iris'].includes(name))m.visible=false;
  if(p.customHair&&['Fringe','Ponytail'].includes(name))m.visible=false;
  if(p.customGarment&&m.userData.partSlot==='garment'&&(name!=='Stockings'||library.get(p.customGarment)?.userData.fullOutfit))m.visible=false;
  for (const material of [].concat(m.material)) {
   const lease = acquireMmdTexture(material.map, name, p);
   material.map = lease.texture;
   textureLeases.push(lease);
  }
 }
 if(shoulderDelta){for(const side of ['left','right']){const b=bones[side+'Shoulder']||bones[side+'UpperArm'];if(b)b.position.x+=(side==='left'?1:-1)*shoulderDelta;}root.updateMatrixWorld(true);for(const skel of new Set(meshes.filter(m=>m.isSkinnedMesh).map(m=>m.skeleton)))skel.calculateInverses();}
 const rig={skeleton,indices:new Map(skeleton.bones.map((bone,index)=>[bone.name,index]))};
 const part=id=>{if(!id)return null;const value=library.get(id);if(!value)throw new Error('A selected library part is unavailable.');return value;};
 root.updateMatrixWorld(true);
 const headPivot=root.worldToLocal(bones.head.getWorldPosition(new THREE.Vector3()));
 const slots=[
  [p.customHead,headPivot,1,'head'],
  [p.customHair,headPivot,1,'hair'],
  [p.accessory,new THREE.Vector3(.074+(p.accessoryX??0),1.606+(p.accessoryY??0),.064+(p.accessoryZ??0)),p.accessoryScale??1,'accessory']
 ];
 for(const [id,offset,scale,slot] of slots){
  const source=part(id);if(!source)continue;
  const bound=bindMeshes(positioned(source.clone(true),offset,scale),rig,'head',false);
  bound.traverse(mesh=>{if(mesh.isMesh){mesh.userData.partSlot=slot;meshes.push(mesh);}});
  root.add(bound);imported.push(bound);
 }
 if(p.customGarment){
  const bound=bindGarment(part(p.customGarment),skeleton);
  bound.traverse(mesh=>{if(mesh.isMesh){mesh.userData.partSlot='garment';meshes.push(mesh);}});
  root.add(bound);imported.push(bound);
 } const setValues=values=>{for(const m of meshes)if(m.morphTargetDictionary)for(const [name,value] of Object.entries(values)){const i=m.morphTargetDictionary[name];if(i!==undefined)m.morphTargetInfluences[i]=value;}};
 function setIdentity(params){setValues(identityWeights(params));}
 function preview(pose='relaxed',expressions={},seconds=0){setAvatarPose(bones,skeleton,pose,seconds);setValues({blink:expressions.blink??0,happy:expressions.happy??0,aa:expressions.aa??0});root.updateMatrixWorld(true);skeleton.update();}
 setIdentity(p);
 let triangles=0;root.traverseVisible(m=>{if(m.isMesh)triangles+=(m.geometry.index?.count??m.geometry.attributes.position.count)/3;});
 return {root,bones,skeleton,triangles:Math.round(triangles),setIdentity,preview,dispose:cleanup};
 } catch(error) { cleanup(); throw error; }
}





