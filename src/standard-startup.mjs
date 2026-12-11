/** SHA of the previously installed clothed standard, used only for precise local migration. */
export const OLD_STANDARD_SHA = '5c35a661d6f772a7826cf1b896dbea51bc1239e48faffb849e7b7ba39f6423d8';

export const PREVIOUS_BODY_STANDARD_SHA = '08caaead1434daf0b4411f93e2590cf6934cd3d99761fe5e867a65b105072050';
export const PREVIOUS_SCULPT_STANDARD_SHA = '0c535a6dce5256a9135f397603696ade9276701433b5422b6fd132528a1b5f0e';
const LEGACY_STOCK_HASHES = new Set([OLD_STANDARD_SHA, PREVIOUS_BODY_STANDARD_SHA, PREVIOUS_SCULPT_STANDARD_SHA]);
export const PREVIOUS_FIXED_BODY_SHA = 'c3da9d3db69ef68d3239eb977f109fb49e2240589d1ee82839e3359987780e6a';
const LEGACY_FIXED_HASHES = new Set([PREVIOUS_FIXED_BODY_SHA, '89c89da477b4e4a87aff34d4352c39589be0a3d1d118b04c44fb3e8162c3f2d6',
  '603c1f79c3536d81c03a0e067b0e356c12c85f819e1dc7b1e1ea8478d9a44132',
  'a75e881be75ab4ec85510ef500ad253a4f32a1b7344d60e8d8d05a38d7a8cc8b',
  '9bda6cf1e7d4fbc1e72809443c7aa152d75085f5ea0db4dffd0a86803a2cdbf4',
  '04fdf1af2086236457a219f7a1866a3ce535a3db05b0e8a3267f50d2318e1bf2',
  '99cdf218b1c05790b22ce9979c436a51c42f3034ea97c463c4e7a444fa888043',
  '863fbb9aedb65dc0d97620e91beb6d93b176a7c34400eec3efd861b28c5d8e58']);
const fixedNames = new Set(['Fixed body', 'Standard Body']);

/** Update only the exact previously installed Fixed body, leaving custom imports intact. */
export async function upgradeInstalledFixedBody(project, digest, loadReplacement) {
  const targets = [];
  for (const part of project.parts) {
    if (part.slot === 'character' && fixedNames.has(part.name) && LEGACY_FIXED_HASHES.has(await digest(part))) targets.push(part.id);
  }
  if (!targets.length) return project;
  const data = await loadReplacement();
  if (!data || LEGACY_FIXED_HASHES.has(await digest({ slot: 'character', data }))) return project;
  const ids = new Set(targets);
  return { ...project, parts: project.parts.map(part => ids.has(part.id) ? { ...part, name: 'Standard Body', data } : part) };
}

/** Keep cast records and model IDs intact while replacing the known installed source. */
export async function upgradeInstalledStandard(project, digest, loadReplacement) {
  const eligible=new Map();
  for(const part of project.parts) {
    if(part.slot!=='character' || part.name!=='Standard character') continue;
    const hash=await digest(part);
    if(LEGACY_STOCK_HASHES.has(hash)) eligible.set(part.id,hash);
  }
  if(!eligible.size)return project;
  const data=await loadReplacement();
  if(!data)return project;
  const replacementHash=await digest({slot:'character',data});
  const targets=new Set();
  for(const [id,hash] of eligible)if(hash!==replacementHash)targets.add(id);
  if(!targets.size)return project;
  return {...project,parts:project.parts.map(part=>targets.has(part.id)?{...part,data}:part)};
}

/** Resolve only official legacy recipes to the verified installed replacement. */
export async function resolveLegacyStandardRecipe(expected, parts, digest, loadStandard, loadFixedBody) {
  if (expected.slot !== 'character') return null;
  let loadInstalled;
  if (fixedNames.has(expected.name) && LEGACY_FIXED_HASHES.has(expected.sha256)) loadInstalled = loadFixedBody;
  if (expected.name === 'Standard character' && LEGACY_STOCK_HASHES.has(expected.sha256)) loadInstalled = loadStandard;
  const installed = await loadInstalled?.();
  if(!installed?.sha) return null;
  for(const part of parts) {
    if(part.slot==='character' && (part.name===expected.name || (loadInstalled===loadFixedBody && fixedNames.has(part.name))) && await digest(part)===installed.sha) return part;
  }
  return null;
}
