import { Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin } from '@pixiv/three-vrm';

globalThis.openVrm=async data=>{
  const buffer=Uint8Array.from(atob(data),c=>c.charCodeAt(0)).buffer;
  const loader=new GLTFLoader().register(parser=>new VRMLoaderPlugin(parser));
  const {scene,userData}=await loader.parseAsync(buffer,'');
  const meshes=[];scene.traverse(mesh=>{if(mesh.isSkinnedMesh)meshes.push(mesh);});
  const before=meshes.map(mesh=>Float32Array.from(mesh.morphTargetInfluences??[]));
  userData.vrm.expressionManager.setValue('blink',1);
  userData.vrm.expressionManager.update();
  const delta=new Vector3();let moved=0;
  for(const [index,mesh] of meshes.entries()){
    for(const [key,weight] of (mesh.morphTargetInfluences??[]).entries()){
      if(Math.abs(weight-before[index][key])<.01)continue;
      const target=mesh.geometry.morphAttributes.position[key];
      for(let i=0;i<target.count;i++)if(delta.fromBufferAttribute(target,i).lengthSq()>1e-8)moved++;
    }
  }
  return {meshes:meshes.length,moved};
};
