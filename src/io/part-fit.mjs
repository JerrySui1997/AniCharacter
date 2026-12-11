import { Float32BufferAttribute, Vector3 } from 'three';

const channels = ['position', 'normal', 'tangent'];
const attributeName = channel => `anichar_rest_${channel}`;

/** Store a neutral correction beside the visible GLB attribute. Later edits to the visible surface still carry through. */
export function addRestOffset(geometry, channel, rest) {
  const current = geometry.attributes[channel];
  if (!current || !rest) return false;
  const delta = new Float32Array(current.count*current.itemSize);
  let different = false;
  for (let i = 0; i < current.count; i++) {
    for (let c = 0; c < current.itemSize; c++) {
      const value = rest.getComponent(i,c) - current.getComponent(i,c);
      delta[i*current.itemSize+c] = value;
      different ||= Math.abs(value) > 1e-7;
    }
  }
  if (different) geometry.setAttribute(attributeName(channel),new Float32BufferAttribute(delta,current.itemSize));
  return different;
}

function restoreAttributes(geometry) {
  for (const channel of channels) {
    // The GLB exporter prefixes custom semantics with '_' and the loader retains their lowercase names.
    const name = '_'+attributeName(channel), delta = geometry.attributes[name];
    if (!delta) continue;
    const display = geometry.attributes[channel];
    if (!display || display.count !== delta.count || display.itemSize !== delta.itemSize) {
      throw new Error('The garment has an incomplete studio fit reference.');
    }
    const array = new Float32Array(display.count*display.itemSize);
    for (let i = 0; i < display.count; i++) {
      for (let c = 0; c < display.itemSize; c++) {
        const value = display.getComponent(i,c) + delta.getComponent(i,c);
        if (!Number.isFinite(value)) throw new Error('The garment has an invalid studio fit reference.');
        array[i*display.itemSize+c] = value;
      }
    }
    geometry.setAttribute(channel,new Float32BufferAttribute(array,display.itemSize));
    geometry.deleteAttribute(name);
    geometry.boundingBox = geometry.boundingSphere = null;
  }
}

/** Restore a studio part's mounting basis while its standard GLB geometry describes the edited character. */
export function restorePartFit(gltf, slot) {
  const part = gltf.parser.json.asset.extras?.anicharacterPart, fit = part?.fit;
  if (!['head','hair','accessory','garment'].includes(slot) || part?.slot !== slot || fit?.version !== 1) return;
  const scene = gltf.scene;
  if (slot !== 'garment') {
    const offset = fit.offset ?? [0,0,0];
    if (!Number.isFinite(fit.scale) || fit.scale <= 0 || !Array.isArray(offset) || offset.length !== 3 || !offset.every(Number.isFinite)) {
      throw new Error('The part has an invalid studio mounting transform.');
    }
    scene.scale.divideScalar(fit.scale);
    scene.position.sub(new Vector3(...offset)).divideScalar(fit.scale);
    scene.updateMatrixWorld(true);
    return;
  }
  if (!Array.isArray(fit.joints)) throw new Error('The garment has an invalid studio joint reference.');
  const nodes = new Map(), surfaces = new Set(), skins = new Map();
  scene.updateMatrixWorld(true);
  scene.traverse(node => {
    const id = gltf.parser.associations.get(node)?.nodes;
    if (id !== undefined) nodes.set(id,node);
    if (!node.isSkinnedMesh) return;
    surfaces.add(node.geometry);
    const skin = node.skeleton;
    if (fit.joints.length && !skins.has(skin)) {
      skins.set(skin,skin.bones.map((bone,i) => bone.matrixWorld.clone().multiply(skin.boneInverses[i])));
    }
  });
  for (const geometry of surfaces) restoreAttributes(geometry);
  for (const row of fit.joints) {
    if (!Array.isArray(row) || row.length !== 4 || !Number.isInteger(row[0]) || !nodes.has(row[0]) || !row.every(Number.isFinite)) {
      throw new Error('The garment has an invalid studio joint reference.');
    }
    const node = nodes.get(row[0]);
    node.position.fromArray(row,1);
    if (!node.matrixAutoUpdate) node.matrix.setPosition(node.position);
  }
  scene.updateMatrixWorld(true);
  for (const [skin,offsets] of skins) {
    skin.boneInverses = skin.bones.map((bone,i) => bone.matrixWorld.clone().invert().multiply(offsets[i]));
    skin.update();
  }
}
