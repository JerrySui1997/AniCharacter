import { inflateSync } from 'three/addons/libs/fflate.module.js';
import { digestBytes } from '../recipe.mjs';

const endpoints = ['lean', 'fuller', 'soft', 'athletic'];
const corrections = ['shoulderCorrection', 'hipCorrection'];
const quantum = .00001;
const signed = value => Number.isFinite(value) ? Math.min(1, Math.max(0, value)) * 2 - 1 : 0;

function unpack(encoded) {
  const bytes = typeof Uint8Array.fromBase64 === 'function' ? Uint8Array.fromBase64(encoded)
    : Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
  return inflateSync(bytes);
}

/** Decode local deltas only for the exact neutral model and primitive they were authored on. */
export async function loadBodyPhysique(bytes, json, profiles) {
  const id = json.asset.extras?.aniBody?.physique?.id;
  if (!id || !profiles || !Object.hasOwn(profiles, id)) return null;
  const profile = profiles[id];
  const primitive = json.meshes?.[json.nodes?.[profile?.node]?.mesh]?.primitives?.[profile?.primitive];
  const position = json.accessors?.[primitive?.attributes?.POSITION];
  if (!position || position.count !== profile.count || profile.sha256 !== await digestBytes(bytes)) return null;
  const targets = new Map();
  let fallback;
  try {
    if (typeof profile.fallback === 'string') {
      fallback = unpack(profile.fallback);
      if (fallback.length !== profile.count) return null;
    }
    for (const name of [...endpoints, ...corrections]) {
      const encoded = profile.targets?.[name];
      if (typeof encoded !== 'string') {
        if (endpoints.includes(name)) return null;
        continue;
      }
      const raw = unpack(encoded);
      if (raw.byteLength !== profile.count * 6) return null;
      const values = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      const deltas = new Float32Array(profile.count * 3);
      for (let i = 0; i < deltas.length; i++) deltas[i] = values.getInt16(i * 2, true) * quantum;
      targets.set(name, deltas);
    }
  } catch {
    return null;
  }
  return { node: profile.node, primitive: profile.primitive, targets, fallback };
}

export function activePhysiqueTargets(targets, appearance) {
  const build = signed(appearance.build), muscle = signed(appearance.muscularity);
  const strengths = [
    -build, build, -muscle, muscle,
    Math.max(0, signed(appearance.shoulders)) * Math.max(0, build, muscle, signed(appearance.upperArmGirth)),
    Math.max(0, signed(appearance.hipWidth)) * Math.max(0, build, signed(appearance.upperLegGirth)),
  ];
  const active = [];
  for (const [i, name] of [...endpoints, ...corrections].entries()) {
    const deltas = targets.get(name);
    if (deltas && strengths[i] > 0) active.push({ deltas, weight: strengths[i] });
  }
  return active;
}
