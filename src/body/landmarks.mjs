import { Box3, Matrix4, Vector3 } from 'three';
import { FIT_POINTS } from './traits.mjs';
import { readSilhouette } from './silhouette.mjs';

const up = new Vector3(0, 1, 0);
const sides = [['left', 1], ['right', -1]];
const sorted = values => values.sort((a, b) => a - b);
const quantile = (values, f) => values[Math.round((values.length - 1) * f)];
function middle(values, fallback) {
  if (!values.length) return fallback;
  sorted(values);
  return (quantile(values, .15) + quantile(values, .85)) / 2;
}

/** Fit an upright anatomical frame from authored joints and the displayed rest surface. */
export function findLandmarks(surfaces, bones, overrides) {
  const known = {}, neutralBounds = new Box3(), samples = [], vertex = new Vector3();
  let rigLandmarkCount = 0;
  for (const id of Object.keys(FIT_POINTS)) {
    if (bones[id]?.isBone) {
      known[id] = bones[id].getWorldPosition(new Vector3());
      rigLandmarkCount++;
    }
    const p = overrides[id];
    if (Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)) known[id] = new Vector3(...p);
  }
  const visible = surfaces.filter(s => s.visible);
  const source = visible.length ? visible : surfaces;
  const count = source.reduce((n, surface) => n + surface.position.count, 0);
  const stride = Math.max(1, Math.ceil(count / 24000));
  for (const s of source) {
    for (let i = 0; i < s.position.count; i++) {
      vertex.fromArray(s.world, i * 3);
      neutralBounds.expandByPoint(vertex);
      if (i % stride === 0) samples.push(vertex.clone());
    }
  }
  if (neutralBounds.isEmpty()) {
    for (const p of Object.values(known)) neutralBounds.expandByPoint(p);
    if (neutralBounds.isEmpty()) neutralBounds.set(new Vector3(-.4, 0, -.1), new Vector3(.4, 1.7, .1));
  }
  const height = Math.max(neutralBounds.max.y - neutralBounds.min.y, 1e-9);
  const crown = samples.filter(p => p.y > neutralBounds.min.y + .86 * height);
  const lower = samples.filter(p => p.y > neutralBounds.min.y + .07*height && p.y < neutralBounds.min.y + .30*height);
  const center = neutralBounds.getCenter(new Vector3());
  center.set(middle(lower.map(p => p.x), middle(crown.map(p => p.x), center.x)), neutralBounds.min.y,
    middle(crown.map(p => p.z), center.z));
  const hips = bones.hips?.getWorldPosition(new Vector3());
  const reference = known.leftUpperLeg && known.rightUpperLeg
    ? known.leftUpperLeg.clone().lerp(known.rightUpperLeg, .5) : hips || known.neck || known.head;
  if (reference) { center.x = reference.x; center.z = reference.z; }
  const across = new Vector3(1, 0, 0);
  for (const joint of ['UpperArm', 'UpperLeg', 'LowerLeg', 'Hand']) {
    const left = known['left' + joint], right = known['right' + joint];
    if (!left || !right) continue;
    const axis = left.clone().sub(right); axis.y = 0;
    if (axis.lengthSq() < height * height * 1e-8) continue;
    across.copy(axis).normalize();
    break;
  }
  const forward = across.clone().cross(up);
  const toWorld = new Matrix4().makeBasis(across, up, forward).scale(new Vector3(height, height, height)).setPosition(center);
  const toUnit = toWorld.clone().invert();
  for (const p of samples) p.applyMatrix4(toUnit);
  const unit = Object.fromEntries(Object.entries(known).map(([id, p]) => [id, p.clone().applyMatrix4(toUnit)]));
  const profile = Object.keys(known).length < Object.keys(FIT_POINTS).length ? readSilhouette(source, toUnit) : null;
  if (!unit.neck) {
    const skull = unit.head;
    const fitted = profile?.neck;
    const neckY = fitted !== undefined && (!skull || Math.abs(skull.y-fitted) < .10) ? fitted : skull ? skull.y-.039 : .76;
    unit.neck = new Vector3(skull?.x ?? 0, neckY, skull?.z ?? 0);
  }
  if (!unit.head) {
    const gap = (profile?.head ?? 0) - unit.neck.y;
    unit.head = unit.neck.clone().add(new Vector3(0, gap > .011 && gap < .11 ? gap : .039, 0));
  }
  const headOffset = unit.head.y-.80;
  const hipEstimate = Math.max(.22, Math.min(.64, .64*(unit.neck.y-.025) + headOffset*(headOffset < 0 ? .20 : .60)));
  for (const [side, sign] of sides) {
    const outer = samples.filter(p => sign * p.x > .105 && p.y > .35 && p.y < .89 && Math.abs(p.z) < .19);
    const xs = sorted(outer.map(p => sign * p.x));
    const tipX = xs.length ? quantile(xs, .99) : .43;
    const tips = outer.filter(p => sign * p.x >= tipX - Math.max(.014, (tipX - .10) * .06));
    const tipY = middle(tips.map(p => p.y), unit.neck.y - .022);
    const shoulderY = Math.abs(tipY - unit.neck.y) < .055 ? tipY : unit.neck.y - .023;
    const shoulder = unit[side + 'UpperArm'] ??= new Vector3(sign * (profile?.shoulderWidth(shoulderY) ?? .099), shoulderY, unit.neck.z);
    const tip = new Vector3(sign * tipX, tipY, middle(tips.map(p => p.z), shoulder.z));
    const wrist = unit[side + 'Hand'] ??= shoulder.clone().lerp(tip, .83);
    unit[side + 'LowerArm'] ??= shoulder.clone().lerp(wrist, .505);
    const feet = samples.filter(p => sign * p.x > .006 && p.y < .095 && Math.abs(p.x) < .19);
    const ankleX = middle(feet.map(p => p.x), sign * .056);
    const zs = sorted(feet.map(p => p.z));
    const ankleZ = zs.length ? quantile(zs, .1) * .65 + quantile(zs, .9) * .35 : 0;
    const pieces = profile?.legParts[sign > 0 ? 0 : 1] ?? [];
    const thighPart = pieces.filter(part => Math.abs(part.top-hipEstimate) < .095).sort((a,b) => b.top-a.top)[0];
    const thigh = unit[side + 'UpperLeg'] ??= new Vector3(ankleX * .91, thighPart?.top ?? hipEstimate, 0);
    const ankle = unit[side + 'Foot'] ??= new Vector3(ankleX, .052, ankleZ);
    unit[side + 'LowerLeg'] ??= thigh.clone().lerp(ankle, .51);
    if (!known[side+'LowerLeg'] && thighPart && pieces.some(part => part !== thighPart && Math.abs(part.top-thighPart.bottom) < .025)) {
      unit[side+'LowerLeg'].y = thighPart.bottom;
    }
  }
  const footForward = {};
  for (const [side] of sides) {
    const ankle = unit[side+'Foot'];
    const toe = bones[side+'Toes']?.getWorldPosition(new Vector3()).applyMatrix4(toUnit);
    const axis = toe ? toe.sub(ankle) : new Vector3();
    axis.y = 0;
    footForward[side] = axis.lengthSq() > 1e-5 ? axis.normalize() : new Vector3(0, 0, 1);
  }
  const landmarks = Object.fromEntries(Object.keys(FIT_POINTS).map(id => [id,
    (known[id] || unit[id].clone().applyMatrix4(toWorld)).toArray()]));
  return { landmarks, unit, footForward, rigLandmarkCount, neutralBounds, toUnit, toWorld };
}
