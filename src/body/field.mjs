import { Matrix3, Matrix4, Vector3 } from 'three';
import { BODY_DEFAULTS } from './traits.mjs';

const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
function smooth(a, b, x) {
  const t = clamp((x - a) / Math.max(b - a, 1e-8));
  return t * t * (3 - 2 * t);
}
const band = (a, b, c, d, x) => smooth(a, b, x) * (1 - smooth(c, d, x));
const mix = (a, b, x) => a + (b - a) * x;

function softenWidth(value) {
  const overlap = Math.abs(value) - .30;
  return overlap > 0 ? Math.sign(value) * (.30 + overlap / (1 + overlap / .23)) : value;
}

// Fingers and feet keep their wrist/ankle attachment even when curled across a joint.
const TRUNK = 0, HEAD = 1, NECK = 2, LEFT_ARM = 3, RIGHT_ARM = 4, LEFT_LEG = 5, RIGHT_LEG = 6;
export const JOINED_SKIN = 11;
export const WEIGHT_COUNT = 12;
export function roleIndex(role = '') {
  if (typeof role !== 'string') return -1;
  const key = role.toLowerCase().replace(/[^a-z]/g, '');
  if (/^(head|hair|face|accessory|jaw|lefteye|righteye)/.test(key)) return HEAD;
  if (key === 'neck') return NECK;
  if (/^(hips|pelvis|spine|chest|upperchest|torso|leftshoulder|rightshoulder)$/.test(key)) return TRUNK;
  const side = key.startsWith('left') ? 0 : key.startsWith('right') ? 1 : -1;
  if (side < 0) return -1;
  if (/hand|thumb|index|middle|ring|little|finger/.test(key)) return 7 + side;
  if (/foot|toe/.test(key)) return 9 + side;
  if (/upperarm|lowerarm|forearm/.test(key)) return LEFT_ARM + side;
  if (/upperleg|lowerleg|thigh|calf|shin/.test(key)) return LEFT_LEG + side;
  return -1;
}

function chain(unit, side, arm) {
  const keys = arm ? ['UpperArm', 'LowerArm', 'Hand'] : ['UpperLeg', 'LowerLeg', 'Foot'];
  const [start, mid, end] = keys.map(key => unit[side + key]);
  const upper = mid.clone().sub(start), lower = end.clone().sub(mid);
  const l1 = Math.max(1e-6, upper.length()), l2 = Math.max(1e-6, lower.length());
  return { arm, start, mid, end, upper, lower, u: upper.clone().divideScalar(l1), v: lower.clone().divideScalar(l2),
    l1, l2, anchor: new Vector3() };
}

// Project onto the actual three-dimensional bone axes. The wrist extension accounts for fingertips.
function segmentPosition(c, p, result) {
  const ux = p.x - c.start.x, uy = p.y - c.start.y, uz = p.z - c.start.z;
  const vx = p.x - c.mid.x, vy = p.y - c.mid.y, vz = p.z - c.mid.z;
  const s = clamp(ux*c.u.x + uy*c.u.y + uz*c.u.z, 0, c.l1);
  const t = clamp(vx*c.v.x + vy*c.v.y + vz*c.v.z, 0, c.l2 + (c.arm ? .085 : 0));
  const ax = ux - c.u.x*s, ay = uy - c.u.y*s, az = uz - c.u.z*s;
  const bx = vx - c.v.x*t, by = vy - c.v.y*t, bz = vz - c.v.z*t;
  const d1 = ax*ax + ay*ay + az*az, d2 = bx*bx + by*by + bz*bz;
  if (d1 <= d2) { result.set(ax, ay, az); return s; }
  result.set(bx, by, bz); return c.l1 + t;
}

/** Blend a central profile and four oriented two-segment limb cages in source-relative units. */
export function createField(frame, nativeShoulders, skinBase, authoredPhysique) {
  const u = frame.unit, neck = u.neck, head = u.head;
  const hip = u.leftUpperLeg.clone().lerp(u.rightUpperLeg, .5);
  const torsoSpan = Math.max(.045, neck.y - hip.y), neckSpan = Math.max(.012, head.y - neck.y);
  const ankleY = Math.min(hip.y - .045, (u.leftFoot.y + u.rightFoot.y) * .5);
  // The studio head pivot sits above the chin. Confine length edits to the neck below it.
  const neckLengthSpan = Number.isFinite(skinBase) ? .5 : 1;
  const limbs = [chain(u, 'left', true), chain(u, 'right', true), chain(u, 'left', false), chain(u, 'right', false)];
  limbs[2].forward = frame.footForward.left;
  limbs[3].forward = frame.footForward.right;
  const radial = new Vector3(), delta = new Vector3();
  const t = Object.fromEntries(Object.keys(BODY_DEFAULTS).map(key => [key, 0]));
  let heightTravel = 0, legLift = 0, neckLength = 0, neutral = true;
  let build = 0, muscularity = 0;

  function statureOffset(y) {
    const leg = clamp((y - ankleY) / (hip.y - ankleY));
    const trunk = clamp((y - hip.y) / torsoSpan);
    return heightTravel * (.65 * leg + .35 * trunk);
  }

  function headDelta(p, out) {
    out.copy(p).sub(head).multiplyScalar(.26 * t.headSize)
      .addScaledVector(deltaNeck, neckLength).addScaledVector(deltaTorso, t.torsoLength * .23);
    out.y += heightTravel;
    return out;
  }
  const deltaTorso = neck.clone().sub(hip), deltaNeck = head.clone().sub(neck);

  function trunkDelta(p, out, role = TRUNK) {
    const section = (p.y - hip.y) / torsoSpan, along = clamp(section);
    const n = clamp((p.y - neck.y) / neckSpan);
    const neckRole = role === NECK;
    const headMix = neckRole ? 0 : smooth(neck.y + neckSpan * .25, head.y + .008, p.y);
    if (headMix >= 1) return headDelta(p, out);
    const nx = mix(neck.x, head.x, n), nz = mix(neck.z, head.z, n);
    const x = p.x - mix(hip.x, neck.x, along), z = p.z - mix(hip.z, neck.z, along);
    const chest = band(.23, .60, .88, 1.04, section), waist = band(-.03, .26, .42, .68, section);
    const pelvis = band(-.65, -.22, .08, .38, section), belly = band(-.15, .18, .38, .65, section);
    const shoulder = band(.46, .83, .98, 1.08, section) * smooth(.02, .085, Math.abs(x));
    const collarWidth = role === JOINED_SKIN ? 1 - smooth(.006, .105, Math.abs(x)) : 1 - smooth(.027, .067, Math.abs(x));
    const neckMix = smooth(neck.y - .025, neck.y + .008, p.y) * (neckRole ? 1 : collarWidth);
    const pectorals = band(.44, .65, .87, 1.01, section);
    const width = softenWidth(.24*build + .34*chest*t.chestWidth + .30*waist*t.waistWidth + .34*pelvis*t.hipWidth
      + .22*shoulder*t.shoulders + .17*pectorals*muscularity);
    const depth = .24*build + .44*chest*t.chestDepth + .14*pelvis*t.hipWidth
      + .32*waist*t.waistDepth + .16*pectorals*muscularity;
    let dx = x*width, dz = z*depth;
    dz += belly*t.belly * (Math.max(z, 0)*.48 + .019*smooth(.004, .042, z));
    dz -= pelvis*t.seat * (Math.max(-z, 0)*.44 + .015*smooth(0, .061, -z));
    dz += pectorals*t.chestProjection * (Math.max(z, 0)*.49 + .019*smooth(.003, .040, z));
    dx = mix(dx, (p.x-nx)*(.35*t.neckWidth + .09*build), neckMix);
    dz = mix(dz, (p.z-nz)*(.35*t.neckWidth + .09*build), neckMix);
    out.set(dx, statureOffset(p.y) - .031*shoulder*t.shoulderSlope, dz).addScaledVector(deltaTorso, along * t.torsoLength * .23)
      .addScaledVector(deltaNeck, n * neckLength);
    if (headMix > 0) out.lerp(headDelta(p, headScratch), headMix);
    if (role === JOINED_SKIN) {
      // A mostly linear length change with eased ends keeps the shortened neck from folding.
      // Carry some length change into the inner shoulders, tapering toward each clavicle.
      const shoulderDistance = Math.hypot(p.x - neck.x, .72 * (p.z - neck.z));
      const rootDepth = .30 * neckSpan * (1 - smooth(0, .105, shoulderDistance));
      const span = clamp((p.y - neck.y + rootDepth) / (neckLengthSpan * neckSpan + rootDepth));
      const end = Math.min(span, 1 - span);
      const eased = (end < .1 ? end * end / .2 : end - .05) / .9;
      const travel = span <= .5 ? eased : 1 - eased;
      out.addScaledVector(deltaNeck, (travel - mix(n, 1, headMix)) * neckLength);
    }
    return out;
  }
  const headScratch = new Vector3(), limbRoot = new Vector3(), limbSample = new Vector3();

  function limbDelta(c, p, endHint, out) {
    const arc = segmentPosition(c, p, radial), joint = (arc - c.l1) / c.l2;
    const elbowMix = smooth(-.17, .17, joint);
    const endMix = mix(smooth(.84, 1.03, joint), 1, endHint);
    const t1 = mix(clamp(arc/c.l1), 1, endHint), t2 = mix(clamp(joint), 1, endHint);
    const upperFraction = arc/c.l1;
    const muscle = c.arm ? .27*band(-.10,.09,.30,.54,upperFraction) + .30*band(.16,.38,.65,.92,upperFraction)
      : .31*band(-.04,.18,.61,.9,upperFraction) + .34*band(.03,.24,.55,.80,joint);
    const radius = (.22*build + .42*mix(c.girth1, c.girth2, elbowMix) + muscle*muscularity) * (1-endMix);
    out.copy(c.anchor).addScaledVector(c.upper, c.length1*t1).addScaledVector(c.lower, c.length2*t2)
      .addScaledVector(radial, radius);
    if (!c.arm) out.y += statureOffset(p.y) - statureOffset(c.start.y);
    // Scale feet about the floor vertically so changing shoe size keeps the sole planted.
    const ex = p.x-c.end.x, ey = p.y-c.end.y, ez = p.z-c.end.z;
    const size = c.endSize * endMix;
    out.x += ex * size;
    out.y += (c.arm ? p.y - c.end.y : p.y) * size;
    out.z += ez * size;
    if (c.jointGirth) {
      const axial = ex*c.v.x + ey*c.v.y + ez*c.v.z;
      const rx = ex-axial*c.v.x, ry = ey-axial*c.v.y, rz = ez-axial*c.v.z;
      const ring = band(-.31,-.105,.045,.22,axial/c.l2) * (1-smooth(.037,.075,Math.hypot(rx,ry,rz)));
      const amount = .41*c.jointGirth*ring;
      out.x += rx*amount; out.y += ry*amount; out.z += rz*amount;
    }
    if (!c.arm && endMix > 0) {
      const front = c.forward;
      const length = (ex*front.x + ez*front.z)*.42*t.footLength*endMix;
      const width = (ex*front.z - ez*front.x)*.45*t.footWidth*endMix;
      out.x += front.x*length + front.z*width;
      out.z += front.z*length - front.x*width;
    }
    // Share the torso field through the armpit and groin before applying each limb's girth.
    const limbMix = smooth(.025, c.arm ? .59 : .48, upperFraction);
    if (limbMix < 1) {
      limbSample.copy(p);
      if (c.arm) {
        // The chest influence levels off beyond the shoulder joint as the arm takes over.
        const side = Math.sign(c.start.x - neck.x);
        const distance = Math.max(0, side * (p.x - c.start.x));
        limbSample.x -= side * distance * distance / (distance + .04);
      }
      out.lerp(trunkDelta(limbSample, limbRoot), 1 - limbMix);
    }
    return out;
  }

  function configure(appearance) {
    let changed = false;
    neutral = true;
    for (const key of Object.keys(t)) {
      const value = Number.isFinite(appearance[key]) ? clamp(appearance[key]) * 2 - 1 : 0;
      const next = nativeShoulders && key === 'shoulders' ? 0 : value;
      changed ||= t[key] !== next;
      neutral &&= next === 0;
      t[key] = next;
    }
    heightTravel = .15*t.height;
    build = authoredPhysique ? 0 : t.build;
    muscularity = authoredPhysique ? 0 : t.muscularity;
    const length = t.neckLength;
    // Ease the compression limit while keeping the existing extension travel.
    neckLength = .68 * (length < 0 ? length + (1 - neckLengthSpan) * length * length : length);
    legLift = 0;
    for (const c of limbs) {
      const part = c.arm ? 'Arm' : 'Leg';
      c.length1 = .26*t['upper' + part + 'Length']; c.length2 = .26*t['lower' + part + 'Length'];
      c.girth1 = t['upper' + part + 'Girth']; c.girth2 = t['lower' + part + 'Girth'];
      c.endSize = .36*(c.arm ? t.handSize : t.footSize) + .055*build;
      c.jointGirth = c.arm ? t.wristGirth : t.ankleGirth;
      trunkDelta(c.start, c.anchor);
      if (!c.arm) legLift -= .5*(c.upper.y*c.length1 + c.lower.y*c.length2);
    }
    return changed;
  }

  function addWeights(p, role, weights, offset = 0, factor = 1) {
    if (role >= 0) { weights[offset + role] += factor; return; }
    let remaining = factor;
    // The lateral gate keeps armpits continuous with the chest and removes the torso from the arm cage.
    for (let side = 0; side < 2; side++) {
      const arm = limbs[side], sign = side ? -1 : 1;
      const shoulder = Math.max(.042, sign * (arm.start.x - neck.x));
      const lateral = smooth(shoulder * .70, shoulder * 1.24, sign*(p.x-neck.x));
      if (!lateral) continue;
      segmentPosition(arm, p, radial);
      const influence = lateral * (1 - smooth(.043, .106, radial.length()));
      weights[offset + LEFT_ARM + side] += remaining * influence;
      remaining *= 1 - influence;
    }
    const legs = remaining * (1 - smooth(hip.y - .08, hip.y + .046, p.y));
    const divider = mix(u.leftUpperLeg.x, u.rightUpperLeg.x, .5);
    const left = smooth(divider - .032, divider + .032, p.x);
    weights[offset + LEFT_LEG] += legs * left;
    weights[offset + RIGHT_LEG] += legs * (1 - left);
    weights[offset + TRUNK] += remaining - legs;
  }

  function blendJoinedSkin(p, weights, offset) {
    const amount = smooth(skinBase - .035, skinBase - .007, p.y);
    for (let role = TRUNK; role <= NECK; role++) {
      const share = weights[offset + role] * amount;
      weights[offset + role] -= share;
      weights[offset + JOINED_SKIN] += share;
    }
  }

  function map(p, weights, offset, out) {
    out.copy(p);
    out.y += legLift;
    if (weights[offset]) out.addScaledVector(trunkDelta(p, delta), weights[offset]);
    if (weights[offset + HEAD]) out.addScaledVector(headDelta(p, delta), weights[offset + HEAD]);
    if (weights[offset + NECK]) out.addScaledVector(trunkDelta(p, delta, NECK), weights[offset + NECK]);
    if (weights[offset + JOINED_SKIN]) out.addScaledVector(trunkDelta(p, delta, JOINED_SKIN), weights[offset + JOINED_SKIN]);
    for (let i = 0; i < 4; i++) {
      const end = weights[offset + 7 + i], weight = weights[offset + LEFT_ARM + i] + end;
      if (weight > 0) out.addScaledVector(limbDelta(limbs[i], p, end / weight, delta), weight);
    }
    return out;
  }
  const basis = new Matrix4(), normalMatrix = new Matrix3();
  const probe = new Vector3(), opposite = new Vector3();
  const axes = [new Vector3(), new Vector3(), new Vector3()];
  function shapeJoinedNormal(p, normal) {
    if (p.y >= head.y + .008) return normal;
    // Differentiate the common field so coincident vertices share the same shading.
    const step = .0001;
    for (const [i, axis] of axes.entries()) {
      probe.copy(p).setComponent(i, p.getComponent(i) + step);
      trunkDelta(probe, axis, JOINED_SKIN).add(probe);
      probe.setComponent(i, p.getComponent(i) - step);
      trunkDelta(probe, opposite, JOINED_SKIN).add(probe);
      axis.sub(opposite).multiplyScalar(.5 / step);
    }
    return normal.applyNormalMatrix(normalMatrix.getNormalMatrix(basis.makeBasis(...axes)));
  }
  configure({});
  return { configure, addWeights, blendJoinedSkin, map, shapeJoinedNormal, get neutral() { return neutral; },
    get headScale() { return 1 + .26*t.headSize; } };
}
