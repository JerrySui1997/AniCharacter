import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { readGlb } from '../../src/import/glb.mjs';

const BODIES = [
  { id: 'fixed', global: 'AniCharacterFixedBodyPack', name: 'Standard Body', file: 'Fixed body.glb', script: 'fixed-body-data.js', variable: 'AniCharacterFixedBodyData' },
];

// Embedded only in the local workspace; the portable editor contains none of these models.
function registerLocalCharacters(example, bodies, physiqueProfiles) {
  const root = new URL('assets/local/standardized/', document.baseURI);
  if (physiqueProfiles) globalThis.AniCharacterPhysiqueProfiles = physiqueProfiles;
  async function offlineBytes(body) {
    const script = document.createElement('script');
    script.src = new URL(body.script, root).href;
    try {
      await new Promise((resolve, reject) => {
        script.onload = resolve;
        script.onerror = () => reject(Error('The local character file is missing. Rebuild the studio after preparing the model.'));
        document.head.append(script);
      });
      const encoded = globalThis[body.variable];
      if (typeof encoded !== 'string') throw Error('The installed character data could not be read.');
      return typeof Uint8Array.fromBase64 === 'function' ? Uint8Array.fromBase64(encoded) : Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    } finally {
      script.remove();
      delete globalThis[body.variable];
    }
  }
  globalThis.AniCharacterBodyPacks = bodies.map(body => {
    const pack = {
      id: body.id, name: body.name, label: body.label ?? body.name,
      sha256: body.sha256, identities: body.identities,
      ...(body.global === 'AniCharacterStandardPack' ? { example } : {}),
      async load() {
        let bytes;
        if (location.protocol === 'file:') bytes = await offlineBytes(body);
        else {
          const response = await fetch(new URL(body.file, root));
          if (!response.ok) throw Error('The installed character could not be opened.');
          bytes = await response.arrayBuffer();
        }
        return new File([bytes], body.file, { type: 'model/gltf-binary' });
      },
    };
    globalThis[body.global] = pack;
    return pack;
  });
}

export async function installedCharacterScript(root) {
  const directory = path.join(root, 'assets/local/standardized');
  const installed = [];
  for (const body of BODIES) {
    let model;
    try { model = await readFile(path.join(directory, body.file)); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    const spec = readGlb(model).json.asset.extras?.aniStandard;
    if (spec?.version !== 1) throw Error(`${body.name} is missing standard character metadata.`);
    await writeFile(path.join(directory, body.script), `globalThis.${body.variable}="${model.toString('base64')}";`);
    installed.push({ ...body, sha256: createHash('sha256').update(model).digest('hex'), identities: spec.identities ?? [] });
  }
  if (!installed.length) return '';
  let example = null;
  if (installed.some(body => body.id === 'stylized')) {
    try { example = JSON.parse(await readFile(path.join(directory, 'All eight faces.anirecipe'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  let physiqueProfiles = null;
  try { physiqueProfiles = JSON.parse(await readFile(path.join(directory, 'Body physique profiles.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const encode = value => JSON.stringify(value).replace(/</g, '\\u003c');
  return `<script>(${registerLocalCharacters.toString()})(${encode(example)},${encode(installed)},${encode(physiqueProfiles)});</script>`;
}
