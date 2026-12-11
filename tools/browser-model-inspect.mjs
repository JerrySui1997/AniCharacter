import { Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin } from '@pixiv/three-vrm';

const expressions = ['blink', 'happy', 'aa'];

function weights(mesh) {
  return Object.fromEntries(Object.entries(mesh.morphTargetDictionary ?? {}).map(
    ([name, index]) => [name, mesh.morphTargetInfluences[index]],
  ));
}

function imageStats(texture) {
  const image = texture.image;
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const shades = new Set();
  for (let index = 0; index < pixels.length; index += 4) {
    shades.add(pixels[index]);
  }
  return { width: canvas.width, height: canvas.height, shades: [...shades].sort((a, b) => a - b) };
}

function moveExpression(vrm, preset, targetMeshes) {
  const before = targetMeshes.map(mesh => Array.from({ length: mesh.geometry.attributes.position.count },
    (_, index) => mesh.getVertexPosition(index, new Vector3())));
  vrm.expressionManager.setValue(preset, 1);
  vrm.update(0);
  const position = new Vector3();
  const distances = targetMeshes.map((mesh, meshIndex) => {
    let distance = 0;
    for (const [index, previous] of before[meshIndex].entries()) {
      distance = Math.max(distance, mesh.getVertexPosition(index, position).distanceTo(previous));
    }
    return distance;
  });
  vrm.expressionManager.setValue(preset, 0);
  vrm.update(0);
  return distances;
}

globalThis.inspectDownloadedAvatar = async ({ data, vrm: isVrm }) => {
  const buffer = Uint8Array.from(atob(data), value => value.charCodeAt(0)).buffer;
  const loader = new GLTFLoader();
  if (isVrm) loader.register(parser => new VRMLoaderPlugin(parser));
  const gltf = await loader.parseAsync(buffer, '');
  const vrm = gltf.userData.vrm;
  const scene = vrm?.scene ?? gltf.scene;
  scene.updateMatrixWorld(true);

  const meshes = [];
  scene.traverse(object => {
    if (object.isMesh) meshes.push(object);
  });
  const face = meshes.find(mesh => mesh.name === 'Face');
  const mouth = meshes.find(mesh => mesh.name === 'Mouth');
  const eyes = meshes.filter(mesh => /^Eye_white(?:_\d+)?$/.test(mesh.name));
  const materials = [...new Set(meshes.flatMap(mesh => [].concat(mesh.material ?? [])))];
  const garments = materials.filter(material => material.name === 'Shirt check' && material.map);
  const activeHairJoints = new Set();
  for (const mesh of meshes.filter(item => item.isSkinnedMesh)) {
    const { skinIndex, skinWeight } = mesh.geometry.attributes;
    for (let i = 0; i < skinIndex.count; i++) {
      for (let component = 0; component < 4; component++) {
        if (skinWeight.getComponent(i, component) <= 0) continue;
        const joint = mesh.skeleton.bones[skinIndex.getComponent(i, component)]?.name;
        if (joint === 'hairLeft' || joint === 'hairRight') activeHairJoints.add(joint);
      }
    }
  }
  const bones = [
    'hips', 'spine', 'head', 'leftShoulder', 'rightShoulder', 'leftUpperArm', 'rightUpperArm',
    'leftLowerArm', 'rightLowerArm', 'leftHand', 'rightHand', 'leftFoot', 'rightFoot',
  ];
  const getBone = name => vrm?.humanoid.getRawBoneNode(name) ?? (isVrm ? null : scene.getObjectByName(name));
  const rig = Object.fromEntries(bones.map(name => {
    const bone = getBone(name);
    return [name, bone && {
      quaternion: bone.quaternion.toArray(),
      position: bone.getWorldPosition(new Vector3()).toArray(),
    }];
  }));
  const shapeWeights = meshes.filter(mesh => mesh.morphTargetInfluences?.length).flatMap(mesh => mesh.morphTargetInfluences);
  const state = {
    rig,
    skinnedMeshCount: meshes.filter(mesh => mesh.isSkinnedMesh).length,
    allWeightsFinite: shapeWeights.every(Number.isFinite),
    shapeWeightCount: shapeWeights.length,
    faceWeights: weights(face),
    eyeWeights: eyes.map(weights),
    mouthWeights: weights(mouth),
    pin: meshes.filter(mesh => /^(pearl|enamel\d+|petal\d+)$/.test(mesh.name)).map(mesh => mesh.name),
    textures: garments.map(material => imageStats(material.map)),
    toonMaterialCount: materials.filter(material => material.isMToonMaterial).length,
    activeHairJoints: [...activeHairJoints].sort(),
    vrmMeta: vrm ? { version: vrm.meta.metaVersion, name: vrm.meta.name, author: vrm.meta.authors?.[0] } : null,
    springCount: vrm?.springBoneManager?.joints.size ?? 0,
  };
  if (vrm?.expressionManager) {
    state.presetNames = expressions.filter(name => vrm.expressionManager.getExpression(name));
    state.expressionMovement = {
      blink: moveExpression(vrm, 'blink', eyes),
      happy: moveExpression(vrm, 'happy', [mouth]),
      aa: moveExpression(vrm, 'aa', [mouth]),
    };
    state.postFaceWeights = weights(face);
  }
  return state;
};
