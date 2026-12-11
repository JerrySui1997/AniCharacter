const aliases = {
  blink: ['blink', 'Blink'],
  aa: ['aa', 'A', 'a'],
  happy: ['happy', 'joy', 'Joy'],
};

/** A character's non-base weights share one unit. The rest belongs to its carrier. */
export function normalizeIdentityWeights(value = {}, names = null) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Identity weights must be an object.');
  const entries = Object.entries(value);
  if (entries.length > 32) throw new Error('Too many identity weights.');
  let total = 0;
  for (const [name, weight] of entries) {
    if (!name.trim() || name.length > 80 || (names && !names.slice(1).includes(name))) throw new Error('Unknown identity name.');
    if (!Number.isFinite(weight) || weight < 0 || weight > 1) throw new Error('Identity weights must be between zero and one.');
    total += weight;
  }
  if (total > 1 + 1e-8) throw new Error('Identity weights must sum to at most one.');
  return Object.fromEntries(entries);
}

/** Preserve the slider being edited. If needed, reduce the other non-base contributors proportionally. */
export function setIdentityWeight(current, name, weight, names) {
  const donors = names.slice(1);
  if (!donors.includes(name)) throw new Error('Unknown identity name.');
  if (!Number.isFinite(weight) || weight < 0 || weight > 1) throw new Error('Identity weight is outside its range.');
  const others = donors.filter(other => other !== name);
  const sum = others.reduce((total, other) => total + (current[other] ?? 0), 0);
  const scale = sum > 1-weight ? (1-weight)/sum : 1;
  return Object.fromEntries(donors.map(donor => [donor, donor === name ? weight :
    Math.round((current[donor] ?? 0) * scale * 1e9)/1e9]));
}

export function selectIdentity(name, names) {
  if (!names.includes(name)) throw new Error('Unknown identity name.');
  return Object.fromEntries(names.slice(1).map(donor => [donor, donor === name ? 1 : 0]));
}

function targetIndex(mesh, name) {
  if (typeof name !== 'string') return -1;
  const original = mesh.userData.sourceTargetNames?.indexOf(name) ?? -1;
  if (original >= 0) return original;
  const index = mesh.morphTargetDictionary?.[name];
  return Number.isInteger(index) ? index : -1;
}

export function standardIdentityInfo(template) {
  const spec = template?.userData?.sourceAsset?.extras?.aniStandard;
  if (spec?.version !== 1 || !Array.isArray(spec.identities)) return null;
  const names = [...spec.identities];
  if (names.length < 2 || names.length > 33 || spec.base !== names[0] ||
      new Set(names).size !== names.length || names.some(n => typeof n !== 'string' || !n.trim() || n.length > 80)) return null;
  const defaults = new Map();
  let inconsistent = false;
  template.traverse(mesh => {
    if (!mesh.isMesh || !mesh.morphTargetInfluences) return;
    for (const donor of names.slice(1)) {
      const index = targetIndex(mesh, 'Identity/'+donor);
      if (index < 0) continue;
      const value = mesh.morphTargetInfluences[index];
      if (defaults.has(donor) && Math.abs(defaults.get(donor)-value) > 1e-7) inconsistent = true;
      defaults.set(donor, value);
    }
  });
  if (inconsistent || defaults.size !== names.length-1) return null;
  try {
    const initial = normalizeIdentityWeights(Object.fromEntries([...defaults].filter(([,v])=>v!==0)), names);
    return {names, initial, expressions: spec.expressions ?? {}, correctives: spec.correctives ?? {},
      eyelids: spec.expressionGroups?.eyelids ?? [], faceFeatures: template.standardFace};
  } catch { return null; }
}

export function applyStandardIdentity(model, weights, names) {
  const safe = normalizeIdentityWeights(weights, names);
  model.traverse(mesh => {
    if (!mesh.isMesh || !mesh.morphTargetInfluences) return;
    for (const donor of names.slice(1)) {
      const index = targetIndex(mesh, 'Identity/'+donor);
      if (index >= 0) mesh.morphTargetInfluences[index] = safe[donor] ?? 0;
    }
  });
}

export function applyStandardExpressions(model, values, mapping = {}, correctives = {}, eyelids = []) {
  const weights = {blink: values.blink ?? 0, happy: values.happy ?? 0, aa: values.aa ?? 0};
  // These two authored poses close the same eyelids. A full regular blink takes precedence.
  if (Array.isArray(eyelids) && eyelids.includes('blink') && eyelids.includes('happy')) weights.happy *= 1-weights.blink;
  model.traverse(mesh => {
    const influences = mesh.morphTargetInfluences;
    if (!mesh.isMesh || !influences) return;
    for (const [control, fallback] of Object.entries(aliases)) {
      const name = [mapping[control], ...fallback].find(candidate => targetIndex(mesh, candidate) >= 0);
      if (name) influences[targetIndex(mesh, name)] = weights[control];
    }
    // Corrective blendshapes transfer the posed lids and mouth using the same field as the neutral face.
    for (const [donor, targets] of Object.entries(correctives)) {
      const identity = targetIndex(mesh,'Identity/'+donor);
      if (identity < 0 || !targets) continue;
      for (const control of Object.keys(aliases)) {
        const correction = targetIndex(mesh, targets[control]);
        if (correction >= 0) influences[correction] = influences[identity] * weights[control];
      }
    }
  });
}
