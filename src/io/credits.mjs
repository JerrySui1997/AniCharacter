const GROZA_ARCHIVE_HASH = 'be65999ec4613632063cfff1fbba3d1fba853697ba9ea3d5d504a35b0d8e7635';
export const CC0_URL = 'https://creativecommons.org/publicdomain/zero/1.0/';

export function isCc0(source) {
  return source?.license === 'CC0-1.0' && source.licenseUrl === CC0_URL;
}

export function isGroza(source) { return source?.sourceSha256 === GROZA_ARCHIVE_HASH; }

/** Read the attribution declared by a GLB. An empty list conveys no permission information. */
export function readAssetCredits(asset = {}) {
  if (Array.isArray(asset.extras?.partCredits)) return distinctCredits(asset.extras.partCredits);
  const source = asset.extras?.source;
  return distinctCredits([{ copyright: asset.copyright, source }]);
}

function distinctCredits(entries) {
  const result = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const credit = {};
    if (typeof entry.copyright === 'string' && entry.copyright.trim()) credit.copyright = entry.copyright.trim();
    if (entry.source && typeof entry.source === 'object' && !Array.isArray(entry.source)) {
      credit.source = Object.fromEntries(Object.entries(entry.source).filter(([, value]) => typeof value === 'string'));
      if (!Object.keys(credit.source).length) delete credit.source;
    }
    if (credit.source || credit.copyright) result.set(credit.source?.sourceSha256 || credit.source?.sha256 || JSON.stringify(credit), credit);
  }
  return [...result.values()];
}

/** Keep source-specific permissions on avatars assembled from a previously exported Groza part. */
export function grozaInCredits(credits) {
  return credits.find(credit => isGroza(credit.source))?.source ?? null;
}

/** Write only notices for assets included in this export, preserving their original text. */
export function writeAssetCredits(asset, { source = null, credits = [] } = {}) {
  const entries = [...credits];
  if (source) {
    const notice = isGroza(source) ? `Model by ${source.author}. PMX rigging and fixes by ${source.rigging}.`
      : `${source.model} by ${source.author}${source.license ? ' · ' + source.license : ''}`;
    entries.push({ source, copyright: notice });
  }
  const included = distinctCredits(entries);
  if (!included.length) return;
  const notices = [...new Set(included.map(credit => credit.copyright || credit.source?.terms).filter(Boolean))];
  if (notices.length) asset.copyright = notices.join('\n');
  const primary = source || grozaInCredits(included) || included.find(credit => credit.source)?.source;
  asset.extras = { ...asset.extras, ...(primary && { source: primary }), partCredits: included };
}
