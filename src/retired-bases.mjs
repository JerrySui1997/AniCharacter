import { makeProject } from './project.mjs';
import { OPEN_BASELINE } from './open/avatar.mjs';

// Existing casts can reopen their source packs from the original workspace.
// New characters are created from the installed standard, Groza or Girush.
export const retiredPacks = new Map([
  ['open-v1', ['AniCharacterOpenPack', 'Eden', 'assets/open/base-pack.js']],
  ['amarillo-v1', ['AniCharacterAmarilloPack', 'Amarillo', 'assets/amarillo/base-pack.js']],
  ['hiyori-v1', ['AniCharacterHiyoriPack', 'Hiyori', 'assets/local/legacy-hiyori-pack.js']],
]);

const stockPalettes = new Map([
  ['studio', null], ['open-v1', OPEN_BASELINE],
  ['amarillo-v1', {skinColor:'#f2ccba',eyeColor:'#8d554b',hairColor:'#28313e',hairAccent:'#495668',shirtColor:'#4a5662',jacketColor:'#394651'}],
  ['hiyori-v1', {skinColor:'#ffdeca',eyeColor:'#dd4775',hairColor:'#8e3627',hairAccent:'#a94b32',shirtColor:'#d28720',jacketColor:'#c47b16'}],
]);

function sameSettings(a,b) {
  if (a===b) return true;
  if (!a || !b || typeof a!=='object' || typeof b!=='object') return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length && keys.every(k=>Object.hasOwn(b,k) && sameSettings(a[k],b[k]));
}

/** Clean only the untouched, automatically created starter records in a restored cast. */
export function withoutRetiredStarters(project) {
  const characters=project.characters.filter(character=>{
    const base=character.appearance.base;
    if(!stockPalettes.has(base))return true;
    const generatedMira=/^character-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(character.id) &&
      /^Mira(?: [1-9]\d*)?$/.test(character.name);
    if(!generatedMira && !['mira','ren'].includes(character.id))return true;
    const samples=makeProject(base,stockPalettes.get(base)).characters;
    const sample=samples.find(c=>c.id===(generatedMira?'mira':character.id));
    if(generatedMira){sample.id=character.id;sample.name=character.name;}
    // The procedural starter also shipped with the Aster pin equipped.
    if(base==='studio' && character.id==='mira' && character.appearance.accessory==='aster-pin')sample.appearance.accessory='aster-pin';
    return !sameSettings(character,sample);
  });
  if(characters.length===project.characters.length)return project;
  return {...project,characters,activeId:characters.some(c=>c.id===project.activeId)?project.activeId:characters[0]?.id??null};
}
