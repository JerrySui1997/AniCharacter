import { DoubleSide, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin } from '@pixiv/three-vrm';

const EYE_SURFACES = ['Face', 'Sclera', 'Lashes', 'Iris'];
const PRESETS = ['blink', 'happy', 'aa'];

const targets = mesh => Object.fromEntries(Object.entries(mesh.morphTargetDictionary ?? {}).map(
  ([name, index]) => [name, mesh.morphTargetInfluences[index]],
));

function positions(mesh) {
  const point = new Vector3();
  return Array.from({ length: mesh.geometry.attributes.position.count }, (_, index) =>
    mesh.getVertexPosition(index, point).applyMatrix4(mesh.matrixWorld).toArray());
}

function rangeOf(eyePositions) {
  const x = eyePositions.map(point => point[0]);
  const y = eyePositions.map(point => point[1]);
  return [Math.min(...x) - .01, Math.max(...x) + .01, Math.min(...y) - .01, Math.max(...y) + .01];
}

function rasterTriangle(a, b, c, id, depth, visible, width, height, doubleSided) {
  const ax = b[0] - a[0], ay = b[1] - a[1], bx = c[0] - a[0], by = c[1] - a[1];
  const det = ax * by - bx * ay;
  if (Math.abs(det) < 1e-9 || (det < 0 && !doubleSided)) return;
  const loX = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])));
  const loY = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])));
  const hiX = Math.min(width, Math.ceil(Math.max(a[0], b[0], c[0])));
  const hiY = Math.min(height, Math.ceil(Math.max(a[1], b[1], c[1])));
  for (let y = loY; y < hiY; y++) {
    for (let x = loX; x < hiX; x++) {
      const dx = x + .5 - a[0], dy = y + .5 - a[1];
      const u = (dx * by - bx * dy) / det, v = (ax * dy - dx * ay) / det;
      if (u < 0 || v < 0 || u + v > 1) continue;
      const index = y * width + x;
      const z = a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]);
      if (z > depth[index]) {
        depth[index] = z;
        visible[index] = id;
      }
    }
  }
}

function visibleEyes(bySurface, bounds) {
  // Orthographic +Z depth probe of the actual skinned and morphed eye/lid surfaces.
  const width = 400, height = 170;
  const [minX, maxX, minY, maxY] = bounds;
  const depth = new Float64Array(width * height).fill(-Infinity);
  const visible = new Uint8Array(width * height);
  for (const [index, name] of EYE_SURFACES.entries()) {
    const mesh = bySurface.get(name);
    const points = positions(mesh).map(([x, y, z]) => [
      (x - minX) * width / (maxX - minX), (y - minY) * height / (maxY - minY), z,
    ]);
    const indices = mesh.geometry.index;
    const count = indices?.count ?? points.length;
    for (let vertex = 0; vertex < count; vertex += 3) {
      const a = indices ? indices.getX(vertex) : vertex;
      const b = indices ? indices.getX(vertex + 1) : vertex + 1;
      const c = indices ? indices.getX(vertex + 2) : vertex + 2;
      rasterTriangle(points[a], points[b], points[c], index + 1, depth, visible, width, height, mesh.material.side === DoubleSide);
    }
  }
  const eyes = [{ iris: 0, sclera: 0 }, { iris: 0, sclera: 0 }];
  for (const [index, surface] of visible.entries()) {
    const eye = eyes[(index % width) < width / 2 ? 0 : 1];
    if (surface === 2) eye.sclera++;
    if (surface === 4) eye.iris++;
  }
  return eyes;
}

function textureStats(material, exactAlpha) {
  const image = material.map?.image;
  if (!image) return null;
  const thumbnail = document.createElement('canvas');
  thumbnail.width = thumbnail.height = 32;
  const context = thumbnail.getContext('2d');
  context.drawImage(image, 0, 0, 32, 32);
  const pixels = context.getImageData(0, 0, 32, 32).data;
  const colors = new Set();
  for (let i = 0; i < pixels.length; i += 4) {
    colors.add((pixels[i] << 16) + (pixels[i + 1] << 8) + pixels[i + 2]);
  }
  const result = { width: image.width, height: image.height, uniqueColors: colors.size };
  if (exactAlpha) {
    thumbnail.width = image.width;
    thumbnail.height = image.height;
    context.drawImage(image, 0, 0);
    const fullSize = context.getImageData(0, 0, image.width, image.height).data;
    let minAlpha = 255;
    let translucentPixels = 0;
    for (let i = 3; i < fullSize.length; i += 4) {
      minAlpha = Math.min(minAlpha, fullSize[i]);
      if (fullSize[i] < 255) translucentPixels++;
    }
    Object.assign(result, { minAlpha, translucentPixels });
  }
  return result;
}

globalThis.inspectMmdDownload = async ({ data, asVrm }) => {
  const loader = new GLTFLoader();
  if (asVrm) loader.register(parser => new VRMLoaderPlugin(parser));
  const gltf = await loader.parseAsync(Uint8Array.from(atob(data), value => value.charCodeAt(0)).buffer, '');
  const vrm = gltf.userData.vrm;
  const scene = vrm?.scene ?? gltf.scene;
  scene.updateMatrixWorld(true);
  const bySurface = new Map();
  scene.traverse(object => { if (object.isSkinnedMesh) bySurface.set(object.userData.surface || object.name, object); });
  const surfaces = {};
  for (const [name, mesh] of bySurface) {
    const { geometry, skeleton, material } = mesh;
    surfaces[name] = {
      triangles: (geometry.index?.count ?? geometry.attributes.position.count) / 3,
      weights: targets(mesh),
      jointCount: skeleton.bones.length,
      joints: [...new Set(Array.from({ length: geometry.attributes.skinIndex.count }, (_, i) =>
        Array.from({ length: 4 }, (_, component) =>
          geometry.attributes.skinWeight.getComponent(i, component) > 0
            ? skeleton.bones[geometry.attributes.skinIndex.getComponent(i, component)].name : null,
        ),
      ).flat().filter(Boolean))].sort(),
      hasUv: Boolean(geometry.attributes.uv),
      texture: textureStats(material, name === 'Iris'),
    };
  }

  const rig = {};
  const boneNames = [
    'hips', 'spine', 'head', 'leftEye', 'rightEye', 'leftUpperArm', 'leftLowerArm', 'leftHand',
    'rightUpperArm', 'rightLowerArm', 'rightHand', 'leftFoot', 'rightFoot',
  ];
  for (const name of boneNames) {
    const bone = asVrm ? vrm?.humanoid.getRawBoneNode(name) : scene.getObjectByName(name);
    if (bone) rig[name] = { position: bone.getWorldPosition(new Vector3()).toArray(), quaternion: bone.quaternion.toArray() };
  }

  const presets = PRESETS.filter(name => vrm?.expressionManager?.getExpression(name));
  const bounds = rangeOf(positions(bySurface.get('Iris')));
  const open = visibleEyes(bySurface, bounds);
  const setPreset = (preset, value) => {
    if (vrm) {
      vrm.expressionManager.setValue(preset, value);
      vrm.update(0);
    } else {
      for (const mesh of bySurface.values()) {
        const morph = mesh.morphTargetDictionary?.[preset];
        if (morph !== undefined) mesh.morphTargetInfluences[morph] = value;
      }
    }
    scene.updateMatrixWorld(true);
  };
  setPreset('blink', 1);
  const closed = visibleEyes(bySurface, bounds);
  const blinkWeight = bySurface.get('Face').morphTargetInfluences[bySurface.get('Face').morphTargetDictionary.blink];
  setPreset('blink', 0);

  const motion = {};
  for (const name of ['happy', 'aa']) {
    const mesh = bySurface.get('Mouth');
    const before = positions(mesh);
    setPreset(name, 1);
    const during = positions(mesh);
    motion[name] = Math.max(...during.map((point, i) => Math.hypot(...point.map((value, axis) => value - before[i][axis]))));
    setPreset(name, 0);
  }
  return {
    surfaces, rig, open, closed, blinkWeight, motion, presets,
    springCount: vrm?.springBoneManager?.joints.size ?? 0,
    faceAfter: targets(bySurface.get('Face')),
    asset: gltf.asset,
    meta: vrm?.meta ?? null,
  };
};
