import { BufferAttribute, Matrix3, Vector3 } from 'three';
import { FACE_GROUPS, pairedFaceFeatures, readFaceAsymmetry, readFaceFeatures } from './controls.mjs';
import { featureOffset } from './field.mjs';

const definitions = [];
for (const [group, controls] of Object.entries(FACE_GROUPS)) {
  const poses = group === 'Eyes' ? ['blink', 'happy'] : group === 'Brows' ? [] : ['aa'];
  for (const key of Object.keys(controls)) {
    const name = 'Feature/' + key;
    definitions.push({ key, group, name, poses });
  }
}
const asymmetric = definitions.filter(({key})=>pairedFaceFeatures.has(key)).map(feature=>({
  ...feature, name:'FaceSide/'+feature.key, asymmetric:true,
}));
const correctionName = (feature, pose) => (feature.asymmetric?'FaceSideFit/':'FeatureFit/') + feature.key + '/' + pose;
const aperture = new Set(['eyeWidth', 'eyeOpening', 'innerCorner', 'irisSize']);
const layers = { Face: ['skin', 1307], EyeTr: ['cornea', 134], EyeBrows: ['lash', 725],
  Eyes: ['iris', 112], EyesHighlights: ['glint', 56] };

function makeTargets(mesh, layer, origin, units, expressions, missing) {
  const geometry = mesh.geometry, positions = geometry.attributes.position, normals = geometry.attributes.normal;
  const names = mesh.userData.sourceTargetNames;
  const nativeIndex = key => names.indexOf(key);
  const sourcePositions = geometry.morphAttributes.position, sourceNormals = geometry.morphAttributes.normal;
  const browMotion = sourcePositions[nativeIndex('BrowsPositionZ')];
  const point = new Vector3(), normal = new Vector3(), change = new Vector3(), normalChange = new Vector3();
  const dx = new Vector3(), dy = new Vector3(), dz = new Vector3(), matrix = new Matrix3();
  const motion = new Vector3(), oldPoint = new Vector3(), oldNormal = new Vector3();
  const leftChange=new Vector3(),leftNormal=new Vector3(),step=.12;
  const tags = Array.from({ length: positions.count }, (_, i) => layer === 'lash' &&
    motion.fromBufferAttribute(browMotion, i).lengthSq() > 1e-12 ? 'brow' : layer);

  // Use the inverse transpose of the local edit to carry the artist's split normals
  // along with nose, cheek and lip volume. Identical positions get identical offsets.
  function sampleField(feature,tag,side=0) {
    const { x, y, z } = point, inv = 1 / step;
    const offset = (a, b, c, into) => {
      featureOffset(feature.key, feature.group, tag, a, b, c, into);
      if(side) {
        // Blend over the centerline, using the same field on every adjoining surface.
        const t=Math.max(0,Math.min(1,(a+4)/8));
        const right=t*t*(3-2*t);
        into.multiplyScalar(side<0?1-right:right);
      }
      return into;
    };
    offset(x, y, z, change);
    offset(x + step, y, z, dx).sub(change).multiplyScalar(inv);
    offset(x, y + step, z, dy).sub(change).multiplyScalar(inv);
    offset(x, y, z + step, dz).sub(change).multiplyScalar(inv);
    normalChange.set(0, 0, 0);
    if (dx.lengthSq() + dy.lengthSq() + dz.lengthSq() > 1e-15) {
      matrix.set(1 + dx.x, dy.x, dz.x, dx.y, 1 + dy.y, dz.y, dx.z, dy.z, 1 + dz.z).invert().transpose();
      normalChange.copy(normal).applyNormalMatrix(matrix).multiplyScalar(normal.length()).sub(normal);
    }
    change.multiplyScalar(1 / units);
  }

  function sample(feature,tag) {
    if(!feature.asymmetric||point.x<=-4-step) {
      sampleField(feature,tag);
    } else if(point.x>=4) {
      sampleField(feature,tag);
      change.negate();normalChange.negate();
    } else {
      // Subtract two positively deformed normals so an untouched side cancels exactly.
      sampleField(feature,tag,-1);
      leftChange.copy(change);leftNormal.copy(normalChange);
      sampleField(feature,tag,1);
      change.negate().add(leftChange);normalChange.negate().add(leftNormal);
    }
  }

  function append(name, points, shading) {
    const position = new BufferAttribute(points, 3), normal = new BufferAttribute(shading, 3);
    position.name = normal.name = name;
    mesh.morphTargetDictionary[name] = names.length;
    names.push(name);
    mesh.morphTargetInfluences.push(0);
    sourcePositions.push(position);
    sourceNormals.push(normal);
  }

  for (const feature of missing) {
    const size = positions.count * 3, points = new Float32Array(size), shading = new Float32Array(size);
    for (let i = 0; i < positions.count; i++) {
      point.fromBufferAttribute(positions, i).sub(origin).multiplyScalar(units);
      normal.fromBufferAttribute(normals, i);
      sample(feature, tags[i]);
      change.toArray(points, 3 * i);
      normalChange.toArray(shading, 3 * i);
    }
    append(feature.name, points, shading);
    for (const pose of feature.poses) {
      const fitted = new Float32Array(size), fittedNormals = new Float32Array(size);
      const index = nativeIndex(expressions[pose]), pos = sourcePositions[index], norm = sourceNormals[index];
      const closeAperture = pose !== 'aa' && aperture.has(feature.key);
      for (let i = 0; i < positions.count; i++) {
        oldPoint.fromArray(points, i * 3);
        oldNormal.fromArray(shading, i * 3);
        if (closeAperture) {
          // At full closure the lids meet in the carrier's authored blink.
          // This also keeps an enlarged iris behind both lids.
          change.set(0, 0, 0);
          normalChange.set(0, 0, 0);
        } else {
          point.fromBufferAttribute(pos, i);
          normal.fromBufferAttribute(norm, i);
          if (!point.lengthSq() && !normal.lengthSq()) continue;
          point.add(motion.fromBufferAttribute(positions, i)).sub(origin).multiplyScalar(units);
          normal.add(motion.fromBufferAttribute(normals, i));
          sample(feature, tags[i]);
        }
        change.sub(oldPoint).toArray(fitted, i * 3);
        normalChange.sub(oldNormal).toArray(fittedNormals, i * 3);
      }
      append(correctionName(feature, pose), fitted, fittedNormals);
    }
  }
}

/** Install the dials on the known shared topology, or reuse the named targets of an edited export. */
export function prepareStandardFace(template, json) {
  const spec = json.asset.extras?.aniStandard;
  if (spec?.version !== 1 || spec.base !== 'Kestern' || !spec.headNode) return null;
  const node = json.nodes.findIndex(n => n.name === spec.headNode && n.mesh !== undefined);
  if (node < 0) return null;
  const meshIndex = json.nodes[node].mesh;
  if (json.meshes[meshIndex]?.primitives?.length !== Object.keys(layers).length) return null;
  const poses = ['blink', 'happy', 'aa'].map(key => spec.expressions?.[key]);
  if (poses.some(name => typeof name !== 'string')) return null;
  const surfaces = new Map();
  template.traverse(mesh => {
    if (!mesh.isMesh || mesh.userData.sourceNode !== node) return;
    const primitive = json.meshes[json.nodes[node].mesh].primitives[mesh.userData.sourcePrimitive];
    const material = json.materials?.[primitive?.material]?.name;
    if (Object.hasOwn(layers, material)) surfaces.set(material, mesh);
  });
  if (surfaces.size !== Object.keys(layers).length) return null;
  const face = surfaces.get('Face');
  if (!poses.every(name => face.userData.sourceTargetNames?.includes(name))) return null;
  function prepare(family) {
    const required=family.flatMap(f=>[f.name,...f.poses.map(p=>correctionName(f,p))]);
    if([...surfaces.values()].every(mesh=>required.every(name=>mesh.userData.sourceTargetNames?.includes(name)))) return true;
    for (const [material, mesh] of surfaces) {
      const names = mesh.userData.sourceTargetNames, geometry = mesh.geometry;
      if (!names || required.some(name => names.includes(name)) || !geometry.morphTargetsRelative ||
          geometry.attributes.position.count !== layers[material][1] || !geometry.attributes.normal ||
          !['BrowsPositionZ', ...poses].every(name => names.includes(name)) ||
          geometry.morphAttributes.normal?.length !== names.length) return false;
    }
    // Appending weights to a mesh with authored weight animation would change its sampler stride.
    if (json.animations?.some(clip => clip.channels.some(c => c.target.node === node && c.target.path === 'weights'))) return false;
    if (json.nodes.some((n, i) => i !== node && n.mesh === meshIndex)) return false;
    const position = face.geometry.attributes.position;
    const origin = new Vector3().fromBufferAttribute(position, 153);
    // Corresponding lateral socket vertices provide scale even after whole-body fitting.
    const span = position.getX(53) - position.getX(699);
    if (!(span > 0)) return false;
    for (const [material, mesh] of surfaces) makeTargets(mesh, layers[material][0], origin, 138.17276 / span, spec.expressions,family);
    return true;
  }
  if(!prepare(definitions))return null;
  const sideDefinitions=prepare(asymmetric)?asymmetric:[];
  const names = face.userData.sourceTargetNames;
  const channel=f=>({key:f.key,index:names.indexOf(f.name),
    poses:f.poses.map(pose=>[names.indexOf(spec.expressions[pose]),names.indexOf(correctionName(f,pose))])});
  const channels=definitions.map(channel),sideChannels=sideDefinitions.map(channel);
  const defaults=list=>Object.fromEntries(list.map(c=>[c.key,face.morphTargetInfluences[c.index]]));
  try {
    const initial=readFaceFeatures(defaults(channels));
    return {channels,sideChannels,node,initial,initialAsymmetry:readFaceAsymmetry(defaults(sideChannels),initial)};
  } catch {return null;}
}

export function bindFaceFeatures(model, rig) {
  if (!rig) return null;
  const meshes = [];
  model.traverse(mesh => { if (mesh.isMesh && mesh.userData.sourceNode === rig.node) meshes.push(mesh); });
  function updatePose() {
    for (const mesh of meshes) {
      const weights = mesh.morphTargetInfluences;
      for (const { index, poses } of allChannels) {
        for (const [expression, correction] of poses) weights[correction] = weights[index] * weights[expression];
      }
    }
  }
  const allChannels=[...rig.channels,...rig.sideChannels];
  return {
    set(values,asymmetry) {
      for (const mesh of meshes) {
        for (const { key, index } of rig.channels) mesh.morphTargetInfluences[index] = values[key] ?? 0;
        for (const { key, index } of rig.sideChannels) mesh.morphTargetInfluences[index] = asymmetry[key] ?? 0;
      }
      updatePose();
    },
    updatePose,
  };
}
