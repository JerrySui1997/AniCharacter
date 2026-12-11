import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { strToU8, zipSync } from 'three/addons/libs/fflate.module.js';
import { installedCharacterScript } from './standardize/local-library.mjs';
import { nodeResolver } from './node-esbuild-resolver.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const read=name=>readFile(path.join(root,name),'utf8');
async function prepareArchivedHiyori() {
  let model;
  try{model=await readFile(path.join(root,'assets/hiyori/Mizunashi Hiyori.glb'));}
  catch(error){if(error.code==='ENOENT')return;throw error;}
  const json = JSON.parse(model.toString('utf8',20,20+model.readUInt32LE(12)));
  const source = json.asset.extras?.source ?? json.extras?.source;
  if (source?.license !== 'CC0-1.0' || !source.url) throw new Error('Hiyori is missing its source notice.');
  const pack = {
    id:'hiyori-v1', name:'Mizunashi Hiyori', source:{terms:source.url,...source},
    palette:json.extras?.palette ?? json.asset.extras?.palette, data:model.toString('base64'),
  };
  const directory=path.join(root,'assets/local');
  await mkdir(directory,{recursive:true});
  await writeFile(path.join(directory,'legacy-hiyori-pack.js'),'globalThis.AniCharacterHiyoriPack='+JSON.stringify(pack)+';');
}

async function buildLandmarkPack() {
  const dist='node_modules/onnxruntime-web/dist/';
  const [runtime,module,wasm,model,notice]=await Promise.all([
    read(dist+'ort.wasm.min.js'),read(dist+'ort-wasm-simd-threaded.mjs'),
    readFile(path.join(root,dist,'ort-wasm-simd-threaded.wasm')),
    readFile(path.join(root,'assets/anime-landmarks/hrnetv2.onnx')),
    read('assets/anime-landmarks/SOURCE.md'),
  ]);
  const pack={module,wasm:wasm.toString('base64'),model:model.toString('base64')};
  const script='/*\n'+notice+'\n*/\n'+runtime+'\nglobalThis.AniCharacterLandmarkPack='+JSON.stringify(pack)+';';
  await mkdir(path.join(root,'assets/local'),{recursive:true});
  await writeFile(path.join(root,'assets/local/anime-landmarks.js'),script);
  return script;
}

const [bundle,html,css,threeLicense,neutralBody,neutralNotice,assetGuide,landmarkPack]=await Promise.all([
  build({absWorkingDir:root,entryPoints:['src/main.mjs'],bundle:true,format:'iife',platform:'browser',target:['es2022'],minify:true,legalComments:'inline',plugins:[nodeResolver],write:false}),
  read('src/editor.html'),read('src/studio.css'),read('node_modules/three/LICENSE'),
  readFile(path.join(root,'assets/girush/neutral.glb')),read('assets/girush/SOURCE.md'),read('docs/open-assets.md'),
  buildLandmarkPack(),
  prepareArchivedHiyori(),
]);
// Store the portable body inline; decode it only when a new body is requested.
const fallbackScript = 'globalThis.AniCharacterFallbackPack={name:"Girush Young Warrior",load:async()=>{const encoded='+JSON.stringify(neutralBody.toString('base64'))+';const bytes=typeof Uint8Array.fromBase64==="function"?Uint8Array.fromBase64(encoded):Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));return new File([bytes],"Girush Young Warrior.glb",{type:"model/gltf-binary"});}};';
const inline=code=>code.replace(/<\/script/gi,'<\\/script');
const content=html.replace('/* STUDIO_CSS */',()=>css)
  .replace('/* OPEN_BASES */',()=>inline(fallbackScript))
  .replace('/* STUDIO_JS */',()=>inline(bundle.outputFiles[0].text))
  .replace('</html>',()=>'<!-- Three.js license\n'+threeLicense+'\n-->\n</html>');
const localLibrary=await installedCharacterScript(root);
const workspaceHtml=localLibrary ? content.replace('</head>',()=>localLibrary+'</head>') : content;
await writeFile(path.join(root,'AniCharacter.html'),workspaceHtml);

// Package the known open models and their notices explicitly.
const portable=content.replace('<script src="assets/local/groza-pack.js"></script>','');
const files={
  'AniCharacter.html':strToU8(portable),'Character bases.md':strToU8(assetGuide),
  'models/Girush Young Warrior.glb':neutralBody,'notices/Girush.md':strToU8(neutralNotice),
  'notices/Three.txt':strToU8(threeLicense),
  'notices/ONNXRuntime-ThirdPartyNotices.txt':await readFile(path.join(root,'assets/anime-landmarks/ONNXRuntime-ThirdPartyNotices.txt')),
  'assets/local/anime-landmarks.js':strToU8(landmarkPack),
};
await mkdir(path.join(root,'output'),{recursive:true});
await writeFile(path.join(root,'output','AniCharacter Studio.zip'),zipSync(files,{level:4}));
console.log('Built the workspace editor and the portable edition.');
