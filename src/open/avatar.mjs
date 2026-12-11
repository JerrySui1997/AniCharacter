import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { bindMeshes, positioned } from "../binding.mjs";
import { bindGarment } from "../io/garment.mjs";
import { setAvatarPose } from "../pose.mjs";
import { identityWeights } from "../art/head.mjs";
import { tintTexture, fabricTexture } from "./materials.mjs";
async function loadOpenTemplate(bytes) {
  const data = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return new GLTFLoader().parseAsync(data, "");
}
const headNames = new Set(["Face", "Mouth", "Sclera", "Eyeline", "Lashes", "Brows", "Iris", "EyeHighlight", "EyeExtra"]);
const hairNames = new Set(["HairCap", "Hair", "HairAccent"]);
const garmentNames = new Set(["Top", "Pants", "Shoes"]);
const OPEN_BASELINE = Object.freeze({ skinColor: "#d4af9e", eyeColor: "#4a8f8f", hairColor: "#34365d", hairAccent: "#34365d", shirtColor: "#526a83", jacketColor: "#303947" });
const tintKeys = { Face: "skinColor", Skin: "skinColor", Iris: "eyeColor", Hair: "hairColor", HairAccent: "hairAccent", Top: "shirtColor", Skirt: "jacketColor", Pants: "jacketColor" };
const matHasMap = (m) => [].concat(m.material).some((mat) => mat.map);
const baseName = (n) => n.replace(/(?:[_ .-]\d+)$/, "");
function surfaceSlot(mesh, name) {
  if (mesh.userData.partSlot) return mesh.userData.partSlot;
  if (headNames.has(name)) return "head";
  if (hairNames.has(name)) return "hair";
  if (garmentNames.has(name)) return "garment";
  return name === "Skin" ? "body" : null;
}

function applySurfaceColor(mesh, name, appearance, template, textures) {
  const key = mesh.userData.colorChannel ?? tintKeys[name];
  if (!key || !appearance[key]) return;
  const baseline = template.palette?.[key] ?? OPEN_BASELINE[key];
  const accentBaseline = template.palette?.hairAccent ?? OPEN_BASELINE.hairAccent;
  const isHair = key === "hairColor";
  for (const material of [].concat(mesh.material)) {
    if (material.map) {
      const original = material.map;
      const tinted = tintTexture(original, appearance[key], baseline,
        isHair ? appearance.hairAccent : undefined, accentBaseline);
      if (tinted !== original) {
        material.map = tinted;
        textures.push(tinted);
      }
    } else {
      const colorChanged = appearance[key].toLowerCase() !== baseline.toLowerCase();
      const accentChanged = isHair && appearance.hairAccent &&
        appearance.hairAccent.toLowerCase() !== accentBaseline.toLowerCase();
      if (material.color && (colorChanged || accentChanged)) {
        material.color.set(appearance[key]);
        if (isHair && appearance.hairAccent) {
          material.color.lerp(new THREE.Color(appearance.hairAccent), 0.22);
        }
      }
    }
  }
}

// Hiyori's authored arm axes are rotated. Apply the arm swing in world space,
// then express it in each bone's parent space to retain its source rest pose.
function poseHiyori(root, bones, skeleton, rest, pose, seconds) {
  for (const bone of skeleton.bones) bone.quaternion.copy(rest.get(bone));
  root.updateMatrixWorld(true);
  const angle = pose === "raised" ? 0.9 : pose === "rest" ? 0 : -1.1;
  for (const [side, sign] of [["left", 1], ["right", -1]]) {
    const arm = bones[side + "UpperArm"];
    if (!arm?.parent) continue;
    const parentWorld = arm.parent.getWorldQuaternion(new THREE.Quaternion());
    const swing = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), sign * angle);
    const localSwing = parentWorld.clone().invert().multiply(swing).multiply(parentWorld);
    arm.quaternion.premultiply(localSwing);
  }
  if (pose === "lean" && bones.spine) bones.spine.rotateX(0.25);
  if (pose === "turn" && bones.head) bones.head.rotateY(Math.sin(seconds * 1.8) * 0.57);
}

function createOpenAvatar(p, template, library = new Map()) {
  const root = clone(template.scene), bones = Object.create(null), meshes = [], owned = [], materials = [], imports = [], textures = [];
  root.name = "Open avatar";
  const dispose = () => {
    root.removeFromParent();
    for (const g of owned) g.dispose();
    for (const m of materials) m.dispose();
    for (const t of textures) t.dispose();
    for (const o of imports) o.traverse((x) => x.geometry?.dispose());
    for (const s of new Set(meshes.filter((x) => x.isSkinnedMesh).map((x) => x.skeleton))) s.dispose();
  };
  try {
    root.traverse((o) => {
      if (o.isBone) bones[o.name] = o;
      if (o.isMesh) {
        o.geometry = o.geometry.clone();
        owned.push(o.geometry);
        o.material = Array.isArray(o.material) ? o.material.map((m) => m.clone()) : o.material.clone();
        materials.push(...[].concat(o.material));
        o.frustumCulled = false;
        meshes.push(o);
      }
    });
    const rest = new Map(Object.values(bones).map((b) => [b, b.quaternion.clone()]));
    const original = meshes.find((m) => m.isSkinnedMesh)?.skeleton;
    if (!original) throw Error("Open template has no skinned mesh");
    const skeleton = new THREE.Skeleton(original.bones, original.boneInverses.map((m) => m.clone()));
    for (const mesh of meshes) if (mesh.isSkinnedMesh) mesh.bind(skeleton, mesh.bindMatrix.clone());
    const selected = (id) => {
      if (!id) return null;
      const part = library.get(id);
      if (!part) throw Error("A selected library part is unavailable.");
      return part;
    };
    const garment = selected(p.customGarment);
    for (const m of meshes) {
      const name = baseName(m.userData.surface || m.name);
      const slot = surfaceSlot(m, name);
      if (slot) m.userData.partSlot = slot;
      applySurfaceColor(m, name, p, template, textures);
      if (name === "Top" && !matHasMap(m) && p.fabric && p.fabric !== "solid") {
        const fabric = fabricTexture(p.fabric);
        if (fabric) {
          for (const mat of [].concat(m.material)) mat.map = fabric;
          textures.push(fabric);
        }
      }
      const replacedHead = slot === "head" && p.customHead;
      const replacedHair = slot === "hair" && p.customHair;
      const replacedGarment = slot === "garment" && garment &&
        (garment.userData.fullOutfit || name === "Top");
      if (replacedHead || replacedHair || replacedGarment) m.visible = false;
    }
    const shoulderAmount = ((p.shoulders ?? 0.5) - 0.5) * 0.06;
    if (shoulderAmount && bones.leftShoulder && bones.rightShoulder) {
      root.updateMatrixWorld(true);
      const left = bones.leftShoulder.getWorldPosition(new THREE.Vector3());
      const right = bones.rightShoulder.getWorldPosition(new THREE.Vector3());
      const sign = left.x >= right.x ? 1 : -1;
      for (const mesh of meshes) {
        const g = mesh.geometry, pos = g.attributes.position, indices = g.attributes.skinIndex, weights = g.attributes.skinWeight;
        if (!mesh.isSkinnedMesh || !indices || !weights) continue;
        for (let i = 0; i < pos.count; i++) {
          let dx = 0;
          for (let j = 0; j < 4; j++) {
            const b = skeleton.bones[indices.getComponent(i, j)], w = weights.getComponent(i, j);
            if (!b) continue;
            if (/^left(Shoulder|UpperArm|LowerArm|Hand|Thumb|Index|Middle|Ring|Little)/.test(b.name)) dx += w * sign * shoulderAmount;
            else if (/^right(Shoulder|UpperArm|LowerArm|Hand|Thumb|Index|Middle|Ring|Little)/.test(b.name)) dx -= w * sign * shoulderAmount;
          }
          pos.setX(i, pos.getX(i) + dx);
        }
        pos.needsUpdate = true;
        g.computeVertexNormals();
        g.computeBoundingSphere();
      }
      bones.leftShoulder.position.x += sign * shoulderAmount;
      bones.rightShoulder.position.x -= sign * shoulderAmount;
      root.updateMatrixWorld(true);
      skeleton.calculateInverses();
    }
    if (p.outfit === "shirt") for (const mesh of meshes) {
      const name = baseName(mesh.userData.surface || mesh.name);
      if (name !== "Top" && mesh.userData.garmentRegion !== "top") continue;
      const g = mesh.geometry, pos = g.attributes.position, indices = g.attributes.skinIndex, weights = g.attributes.skinWeight;
      if (!pos || !indices || !weights) continue;
      g.computeBoundingBox();
      const center = g.boundingBox.getCenter(new THREE.Vector3());
      for (let i = 0; i < pos.count; i++) {
        let torso = 0;
        for (let j = 0; j < 4; j++) {
          const b = skeleton.bones[indices.getComponent(i, j)];
          if (b && /^(hips|spine|chest|upperChest)$/.test(b.name)) torso += weights.getComponent(i, j);
        }
        const scale = 1 - 0.065 * Math.min(1, torso);
        pos.setX(i, center.x + (pos.getX(i) - center.x) * scale);
        pos.setZ(i, center.z + (pos.getZ(i) - center.z) * scale);
      }
      pos.needsUpdate = true;
      g.computeVertexNormals();
      g.computeBoundingSphere();
    }
    for (const mesh of meshes) {
      const g = mesh.geometry, pos = g.attributes.position;
      if (mesh.userData.partSlot !== "hair" || !pos) continue;
      g.computeBoundingBox();
      const box = g.boundingBox, height = box.max.y - box.min.y, depth = box.max.z - box.min.z;
      if (height < 1e-5) continue;
      for (let i = 0; i < pos.count; i++) {
        let y = pos.getY(i), z = pos.getZ(i);
        const low = THREE.MathUtils.smoothstep(box.max.y - y, height * 0.12, height * 0.8);
        const factor = p.hair === "bob" ? 0.35 : p.hair === "crop" ? 0.7 : 0;
        y += factor * Math.max(0, box.min.y + height * 0.55 - y) * low;
        const front = depth > 1e-5 ? THREE.MathUtils.smoothstep(z, box.min.z + depth * 0.5, box.max.z) : 0;
        y -= ((p.fringe ?? 0.5) - 0.5) * height * 0.16 * front * THREE.MathUtils.smoothstep(box.max.y - y, 0, height * 0.5);
        pos.setY(i, y);
      }
      pos.needsUpdate = true;
      g.computeVertexNormals();
      g.computeBoundingSphere();
    }
    root.updateMatrixWorld(true);
    const head = bones.head;
    const pivot = head ? root.worldToLocal(head.getWorldPosition(new THREE.Vector3())) : new THREE.Vector3();
    const faceBox = new THREE.Box3();
    for (const mesh of meshes) {
      if (mesh.userData.partSlot !== "head") continue;
      mesh.geometry.computeBoundingBox();
      if (mesh.geometry.boundingBox) faceBox.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
    }
    let temple = pivot.clone();
    if (!faceBox.isEmpty()) {
      const size = faceBox.getSize(new THREE.Vector3());
      const world = new THREE.Vector3(faceBox.max.x - size.x * 0.12, faceBox.min.y + size.y * 0.72, faceBox.max.z - size.z * 0.2);
      temple = root.worldToLocal(world);
    }
    const rig = { skeleton, indices: new Map(skeleton.bones.map((b, i) => [b.name, i])) };
    const accessoryOffset = temple.clone().add(new THREE.Vector3(
      p.accessoryX ?? 0, p.accessoryY ?? 0, p.accessoryZ ?? 0,
    ));
    const mounts = [
      [p.customHead, "head", pivot, 1],
      [p.customHair, "hair", pivot, 1],
      [p.accessory, "accessory", accessoryOffset, p.accessoryScale ?? 1],
    ];
    for (const [id, slot, offset, scale] of mounts) {
      const source = selected(id);
      if (!source) continue;
      const group = bindMeshes(positioned(source.clone(true), offset, scale), rig, "head", false);
      group.traverse((m) => {
        if (m.isMesh) {
          m.userData.partSlot = slot;
          meshes.push(m);
        }
      });
      root.add(group);
      imports.push(group);
    }
    if (garment) {
      const group = bindGarment(garment, skeleton);
      group.traverse((m) => {
        if (m.isMesh) {
          m.userData.partSlot = "garment";
          meshes.push(m);
        }
      });
      root.add(group);
      imports.push(group);
    }
    const values = (vals) => {
      for (const m of meshes) if (m.morphTargetDictionary) for (const [n, v] of Object.entries(vals)) {
        const i = m.morphTargetDictionary[n];
        if (i !== void 0) m.morphTargetInfluences[i] = v;
      }
    };
    const setIdentity = (params) => values(identityWeights(params));
    const preview = (pose = "relaxed", expressions = {}, seconds = 0) => {
      if (bones.leftUpperArm && bones.rightUpperArm && bones.leftLowerArm && bones.rightLowerArm && bones.spine && bones.head) {
        if (template.baseId === "hiyori-v1") {
          poseHiyori(root, bones, skeleton, rest, pose, seconds);
        } else {
          setAvatarPose(bones, skeleton, pose, seconds);
          for (const b of skeleton.bones) b.quaternion.premultiply(rest.get(b));
        }
      }
      values({ blink: expressions.blink ?? 0, happy: expressions.happy ?? 0, aa: expressions.aa ?? 0 });
      root.updateMatrixWorld(true);
      skeleton.update();
    };
    setIdentity(p);
    let triangles = 0;
    root.traverseVisible((m) => {
      if (m.isMesh) triangles += (m.geometry.index?.count ?? m.geometry.attributes.position.count) / 3;
    });
    return { root, bones, skeleton, triangles: Math.round(triangles), templePivot: temple.toArray(), setIdentity, preview, dispose };
  } catch (e) {
    dispose();
    throw e;
  }
}
export {
  OPEN_BASELINE,
  createOpenAvatar,
  loadOpenTemplate
};
