import { openFaceMatch } from './face/reference-workspace.mjs';
import { eyePresets } from './face/eye-presets.mjs';
import { openPaintSample } from './face/paint-sample.mjs';
import { readFacePaint } from './face/paint-controls.mjs';
import { upgradeInstalledStandard, upgradeInstalledFixedBody, resolveLegacyStandardRecipe, OLD_STANDARD_SHA } from './standard-startup.mjs';
import { retiredPacks, withoutRetiredStarters } from './retired-bases.mjs';
import { setIdentityWeight, selectIdentity, standardIdentityInfo } from './standard-identity.mjs';
import { FACE_GROUPS, readFaceFeatures } from './face/controls.mjs';
import { Vector3 } from 'three';
import { createViewport } from './viewport.mjs';
import { assembleAvatar, releaseMeshes } from './avatar.mjs';
import { decodePartData, defaultAppearance, defaultLocks, duplicateCharacter, emptyProject, fitCoordinates, generateAppearance, makeProject, MAX_PART_BYTES, MAX_MODEL_BYTES, MAX_CAST_BYTES, parseProject } from './project.mjs';
import { BODY_DEFAULTS, BODY_PRESETS, FIT_POINTS } from './body/traits.mjs';
import { isCharacterFile, prepareCharacter, loadCharacter } from './import/character.mjs';
import { inferFitAxes, sourceToDisplay } from './imported-avatar.mjs';
import { exportImportedCharacter } from './io/character-export.mjs';
import { loadPart } from './io/parts.mjs';
import { exportAvatar } from './io/avatar.mjs';
import { exportCharacterPart } from './io/part-export.mjs';
import { grozaInCredits, isGroza, isCc0 } from './io/credits.mjs';
import { addRecipe, digestBytes, exportRecipe, recipePartDigest } from './recipe.mjs';
import { loadMmdTemplate } from './mmd/avatar.mjs';
import { OPEN_BASELINE } from './open/avatar.mjs';
import { drawIcons, esc, hairNames, outfitNames, icon, inspector, poses, sections, displayValue } from './inspector.mjs';
import { restoreLocal, saveLocal } from './storage.mjs';

const $ = selector => document.querySelector(selector);
const bodyLinks = new Map([['#body', null], ['#fixed-body', 'fixed'], ['#p2-original', 'p2-reference'], ['#p2-blockout', 'p2-blockout']]);
const bodyPacks = globalThis.AniCharacterBodyPacks ?? [];
const bodyPack = id => bodyPacks.find(pack => pack.id === id);
const studioFaces = { round: 'Soft', angular: 'Angular' };
const sameIdentities = (a, b) => a.length === b.length && a.every((name, index) => name === b[index]);
const identityFields = new Set(['jaw','eyeSize','browTilt','pupilSize','head','faceFeatures','faceAsymmetry','facePaint']);
const slots = {accessory:'accessory', hair:'customHair', head:'customHead', garment:'customGarment'};
const neutralPreview = {pose:'relaxed',blink:0,happy:0,aa:0};
const history = {past:[],future:[]};
const pictures = new Map();
const openBodyGroups = new Map();
let project, library = new Map(), avatar, viewport, section='face', frame='portrait', preview={...neutralPreview};
let gesture=null, partSlot='accessory', autosaveTimer, thumbTimer, toastTimer, busy=false;
let pendingWrite=Promise.resolve();
let preserveStoredCast=false;
let fittingId=null, selectedPoint='leftUpperArm';
let faceRegion='Eyes';
let folderSelection;
const templates=new Map();
const paletteKeys=['skinColor','eyeColor','hairColor','hairAccent','shirtColor','jacketColor'];
const active = (p=project) => p.characters.find(c => c.id===p.activeId);

function report(message, error=false) {
  const toast=$('#toast');
  toast.textContent=message; toast.classList.toggle('error',error); toast.hidden=false;
  clearTimeout(toastTimer); toastTimer=setTimeout(()=>toast.hidden=true,error?8000:3500);
}
function status(label,pending=false) { $('#save-status').textContent=label; $('#save-dot').classList.toggle('pending',pending); }
function persistNow() {
  clearTimeout(autosaveTimer);
  if(!project?.activeId||preserveStoredCast)return;
  const revision=project;
  pendingWrite=pendingWrite.catch(()=>{}).then(()=>saveLocal(revision)).then(()=>{
    if(revision===project)status('Saved locally');
  }).catch(()=>{if(revision===project)status('Use Save project to keep changes',true);});
}
function scheduleSave(){
  if(preserveStoredCast){status('Use Save project');return;}
  status('Saving…',true);clearTimeout(autosaveTimer);autosaveTimer=setTimeout(persistNow,240);
}
function remember(previous) {
  history.past.push(previous);
  if(history.past.length>45)history.past.shift();
  history.future.length=0;
}
function drawHistory(){ $('#undo').disabled=!history.past.length; $('#redo').disabled=!history.future.length; }
function amended(changes,p=project) {
  return {...p,characters:p.characters.map(c=>c.id===p.activeId?{...c,...changes}:c)};
}
function applyPreview() {
  if(!avatar)return;
  avatar.preview(preview.pose,preview,performance.now()/1000);
  $('#pose-info').textContent=avatar.model ? 'Source pose' : poses[preview.pose]+' pose';
}
function drawSelection() {
  const character = active();
  $('#stage-name').textContent = character?.name ?? '';
  for (const selector of ['#cast-heading', '#parts-heading', '#part-nav', '#variation-controls',
    '#stage-head', '#stage-foot', '#camera-dock', '#inspector-sidebar', '#statusbar']) {
    $(selector).hidden = !character;
  }
  $('.layout').classList.toggle('empty-cast', !character);
  $('#empty-stage').hidden = Boolean(character);
  $('#save-project').disabled = $('#export-avatar').disabled = !character;
}
function replaceModel(next,cache=library) {
  const nextChar=active(next);
  const previous=project&&active();
  if(avatar && previous?.appearance===nextChar.appearance && cache===library)return;
  if(avatar && previous?.id===nextChar.id && cache===library){
    const keys=Object.keys(nextChar.appearance).filter(k=>nextChar.appearance[k]!==previous.appearance[k]);
    if(keys.length && keys.every(k=>Object.hasOwn(BODY_DEFAULTS,k) && (k!=='shoulders'||nextChar.appearance.base==='imported'))){
      avatar.setBody(fittingId===nextChar.id ? BODY_DEFAULTS : nextChar.appearance);
      viewport?.setFraming(avatar.framing,frame==='full');
      applyPreview();return;
    }
    if(keys.every(k=>identityFields.has(k)||k==='identityWeights'||k==='standardHair')){
      avatar.setIdentity(nextChar.appearance);applyPreview();return;
    }
  }
  const fresh=assembleAvatar(nextChar.appearance,cache,templates);
  fresh.preview(preview.pose,preview,performance.now()/1000);
  if(fittingId===nextChar.id && nextChar.appearance.base==='imported')fresh.setBody(BODY_DEFAULTS);
  viewport?.setModel(fresh.root,fresh.framing,fittingId===nextChar.id &&
    nextChar.appearance.fitUp===previous?.appearance.fitUp && nextChar.appearance.fitFront===previous?.appearance.fitFront);
  avatar?.dispose();
  avatar=fresh;
  const joints=avatar.jointCount??avatar.skeleton?.bones.length??0;
  $('#geometry-info').textContent=avatar.triangles.toLocaleString()+' triangles · '+(joints?joints+' bones':'Static mesh');
  $('#pose-info').textContent=avatar.model?'Source pose':poses[preview.pose]+' pose';
}
function commit(next,{record=true,panel=true,roster=true}={}) {
  const old=project;
  replaceModel(next);
  if(record&&old?.activeId)remember(old);
  project=next;
  if(fittingId!==next.activeId || active().appearance.base!=='imported')fittingId=null;
  drawSelection();
  if(roster)drawCast();
  if(panel)drawInspector();
  drawHistory();scheduleSave();schedulePictures();
}
function navigateHistory(from,to) {
  if(!from.length||busy)return;
  const next=from.at(-1),previous=project;
  commit(next,{record:false});
  from.pop();to.push(previous);gesture=null;drawHistory();
}
function drawCast() {
  const roster=$('#roster');
  const list=document.createDocumentFragment();
  for(const c of project.characters){
    const button=document.createElement('button');
    button.className='person'+(c.id===project.activeId?' active':'');
    button.dataset.person=c.id;
    button.setAttribute('aria-label','Select '+c.name);
    button.setAttribute('aria-pressed',String(c.id===project.activeId));
    const face=document.createElement('span'); face.className='portrait-mini';
    face.style.setProperty('--swatch',c.appearance.skinColor+'70');
    const cached=pictures.get(c.id);
    if(cached){const img=new Image(); img.alt='';img.src=cached.image;face.append(img);}
    else face.textContent=c.name.slice(0,1);
    const text=document.createElement('span');text.className='person-copy';
    const title=document.createElement('b');title.textContent=c.name;
    const a=c.appearance;
    const detail=document.createElement('small');
    detail.textContent=a.base==='imported' ? (project.parts.find(p=>p.id===a.characterModel)?.sourceFormat??'GLB').toUpperCase()+' character'
      : (a.customHair?'Custom hair':hairNames(a)[a.hair])+' · '+(a.customGarment?'Custom fit':outfitNames(a)[a.outfit]);
    text.append(title,detail);
    const dot=document.createElement('span');dot.className='person-dot';
    button.append(face,text,dot);list.append(button);
  }
  roster.replaceChildren(list);
}
function schedulePictures() {
  clearTimeout(thumbTimer);
  if(!viewport)return;
  thumbTimer=setTimeout(()=>{
    let changed=false;
    for(const c of project.characters){
      if(fittingId===c.id)continue;
      const key=JSON.stringify(c.appearance);
      if(pictures.get(c.id)?.key===key)continue;
      const isActive=c.id===project.activeId;
      const instance=isActive?avatar:assembleAvatar(c.appearance,library,templates);
      try{
        instance.preview('relaxed',{});
        pictures.set(c.id,{key,image:viewport.renderPortrait(instance.root,instance.framing)});changed=true;
      }finally{
        if(isActive)applyPreview(); else instance.dispose();
      }
    }
    if(changed)drawCast();
  },280);
}
function selectSection(next) {
  if(!Object.hasOwn(sections,next))return;
  if(fittingId && next!=='body')toggleFit();
  if(next==='body' && section!=='body')setFrame('full');
  if(next==='face' && section!=='face' && avatar?.standard?.faceFeatures)setFrame('portrait');
  section=next;gesture=null;
  drawInspector();
}
function drawChoices(select, entries, selected) {
  select.replaceChildren(...entries.map(([value, label]) => new Option(label, value)));
  if (entries.some(([value]) => value === selected)) select.value = selected;
}
function drawBodySwitch() {
  const { characterModel } = active().appearance;
  const currentBody = library.get(characterModel)?.userData.installedBody;
  const names = avatar?.standard?.names;
  const compatible = names ? bodyPacks.filter(pack => sameIdentities(pack.identities, names)) : [];
  $('#studio-body-switch-wrap').hidden = section !== 'body' || !compatible.length;
  const choices = compatible.map(pack => [pack.id, pack.label]);
  if (compatible.length && !compatible.some(pack => pack.id === currentBody)) {
    choices.unshift(['', project.parts.find(part => part.id === characterModel)?.name ?? 'Current body']);
  }
  drawChoices($('#studio-body-switch'), choices, currentBody);
}
function drawInspector() {
  if(!project?.activeId)return;
  const imported=active().appearance.base==='imported';
  const fittedBody=imported && library.get(active().appearance.characterModel)?.userData.sourceAsset?.extras?.aniBody;
  $('#stage').classList.toggle('unclothed',Boolean(fittedBody));
  if(imported && !(avatar.standard ? ['body','face','hair','pose','variation'] : ['body','variation']).includes(section)){section='body';setFrame('full');}
  drawBodySwitch();
  for(const el of document.querySelectorAll('[data-section]')){
    el.hidden=(imported&&!(avatar.standard ? ['body','face','hair','pose'] : ['body']).includes(el.dataset.section))||(imported&&el.dataset.section==='hair'&&!avatar.standardHair);
    el.classList.toggle('active',el.dataset.section===section);
    el.setAttribute('aria-current',el.dataset.section===section?'page':'false');
  }
  $('#variation-tab').classList.toggle('active',section==='variation');
  const shape=avatar.bodyShape, fitting=imported&&fittingId===active().id;
  const points=Object.keys(FIT_POINTS).length;
  const ui={fitting,selectedPoint,faceRegion,standard:avatar.standard,standardHair:avatar.standardHair,facePaint:avatar.facePaint,landmarks:shape.landmarks,
    fitMode:shape.rigLandmarkCount===0 ? points+' landmarks estimated from the mesh'
      : shape.rigLandmarkCount+' of '+points+' landmarks mapped from bones'+(shape.rigLandmarkCount<points?' · remaining points estimated':'')};
  const panel=$('#inspector');
  for(const details of panel.querySelectorAll('.body-group'))openBodyGroups.set(details.querySelector('summary').textContent,details.open);
  panel.innerHTML=inspector(section,project,active(),preview,templates,ui);
  for(const details of panel.querySelectorAll('.body-group')){
    const name=details.querySelector('summary').textContent;
    if(openBodyGroups.has(name))details.open=openBodyGroups.get(name);
  }
  viewport?.setFitGuide(fitting?shape.landmarks:null,selectedPoint,placeLandmark);
}
function toggleFit(){
  if(active().appearance.base!=='imported')return;
  fittingId=fittingId===active().id?null:active().id;
  avatar.setBody(fittingId?BODY_DEFAULTS:active().appearance);
  viewport?.setFraming(avatar.framing);
  if(fittingId){$('#camera-view').value='front';viewport?.setView('front');setFrame('full');}
  applyPreview();drawInspector();
  if(!fittingId)schedulePictures();
}
function placeLandmark(point,xyz){
  if(!fittingId)return;
  try{patchTrait('fitLandmarks',{...active().appearance.fitLandmarks,[point]:fitCoordinates(point,xyz)});}
  catch(error){report(error.message,true);drawInspector();}
}
function setFitAxis(key,value){
  const a={...active().appearance,[key]:value};
  const other=key==='fitUp'?'fitFront':'fitUp';
  if(a[other].at(-1)===value.at(-1))a[other]=['Z','Y','X'].find(axis=>axis!==value.at(-1));
  const transform=sourceToDisplay(library.get(a.characterModel),a.fitUp,a.fitFront).multiply(avatar.model.parent.matrixWorld.clone().invert());
  a.fitLandmarks=Object.fromEntries(Object.entries(a.fitLandmarks).map(([id,xyz])=>[id,fitCoordinates(id,new Vector3(...xyz).applyMatrix4(transform).toArray())]));
  commit(amended({appearance:a}));
}
function setFrame(next){
  frame=next;viewport?.setFrame(next);
  for(const el of document.querySelectorAll('[data-frame]')){
    const selected=el.dataset.frame===next;el.classList.toggle('chosen',selected);el.setAttribute('aria-pressed',String(selected));
  }
}
function applyEyePreset(preset){
  if(!preset)return;
  const a=active().appearance;
  const asymmetry={...a.faceAsymmetry};
  for(const key of Object.keys(preset.features))delete asymmetry[key];
  const paint={...a.facePaint};
  if(preset.kind==='iris'){
    for(const key of Object.keys(paint))if(/^(iris|rim|pupil|catchlight)/.test(key))delete paint[key];
  }
  commit(amended({appearance:{...a,facePaint:readFacePaint({...paint,...preset.paint}),
    faceFeatures:{...a.faceFeatures,...preset.features},faceAsymmetry:asymmetry}}));
}
function patchTrait(key,value,options){
  if(active().appearance[key]===value)return;
  commit(amended({appearance:{...active().appearance,[key]:value}}),options);
}
function nativeDownload(blob,name) {
  const link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download=name;
  document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(link.href),60000);
}
function cleanName(name) { return name.replace(/[<>:"/\\|?*\x00-\x1f]/g,' ').trim().slice(0,90)||'Character'; }
async function runFileAction(fn) {
  if(busy)return;
  busy=true;document.body.setAttribute('aria-busy','true');
  // Keep the displayed cast stable while an import or export is being assembled.
  document.querySelector('main').inert=true;
  try { return await fn(); } catch(error){ report(error?.message||String(error),true); }
  finally{busy=false;document.querySelector('main').inert=false;document.body.removeAttribute('aria-busy');}
}
function asBase64(bytes) {
  if(bytes.toBase64)return bytes.toBase64();
  const pieces=[];
  for(let offset=0;offset<bytes.length;offset+=24576)pieces.push(btoa(String.fromCharCode(...bytes.subarray(offset,offset+24576))));
  return pieces.join('');
}
async function loadProjectModel(bytes, installedBody) {
  const template = await loadCharacter(bytes);
  try {
    if (installedBody === undefined && bodyPacks.length &&
        template.userData.sourceAsset?.extras?.aniStandard?.bodyVariant === 'unclothed') {
      const sha = await digestBytes(bytes);
      installedBody = bodyPacks.find(pack => pack.sha256 === sha)?.id;
    }
    template.userData.installedBody = installedBody ?? null;
    return template;
  } catch (error) { releaseMeshes(template, true); throw error; }
}
async function openCast(candidate) {
  await loadArchivedTemplates(candidate.characters);
  const missing=candidate.characters.find(c=>!['studio','imported'].includes(c.appearance.base)&&!templates.has(c.appearance.base));
  if(missing)throw new Error(`${missing.name} needs the ${missing.appearance.base} asset pack. Open this cast in a studio with that base installed.`);
  const fresh=new Map(),previousFit=fittingId;
  try{
    const migrated=new Map();
    for(const item of candidate.parts){
      const model=item.slot==='character';
      const bytes=decodePartData(item.data,model?MAX_MODEL_BYTES:MAX_PART_BYTES);
      const source=model?await loadProjectModel(bytes):await loadPart(bytes,item.slot);
      fresh.set(item.id,source);
      if(model&&source.canonicalBytes)migrated.set(item.id,{...item,data:asBase64(source.canonicalBytes)});
    }
    if(migrated.size)candidate=parseProject({...candidate,parts:candidate.parts.map(item=>migrated.get(item.id)??item)});
    for(const c of candidate.characters){
      if(c.id!==candidate.activeId&&c.appearance.customGarment)assembleAvatar(c.appearance,fresh,templates).dispose();
    }
    fittingId=null;
    if (candidate.activeId) replaceModel(candidate,fresh);
  }catch(error){fittingId=previousFit;for(const group of fresh.values())releaseMeshes(group,true);throw error;}
  for(const group of library.values())releaseMeshes(group,true);
  library=fresh;project=candidate;fittingId=null;pictures.clear();history.past.length=0;history.future.length=0;
  drawSelection();drawHistory();drawCast();drawInspector();schedulePictures();
}
async function importPart(file) {
  if(file.size>MAX_PART_BYTES)throw new Error('Choose a self-contained GLB smaller than 16 MiB.');
  const bytes=new Uint8Array(await file.arrayBuffer());
  const group=await loadPart(bytes,partSlot);
  const part={id:'part-'+crypto.randomUUID(),name:file.name.replace(/\.glb$/i,''),slot:partSlot,data:asBase64(bytes)};
  const candidate=amended({appearance:{...active().appearance,[slots[partSlot]]:part.id}});
  candidate.parts=[...candidate.parts,part];
  try{
    parseProject(candidate);
    library.set(part.id,group);
    commit(candidate);
  }catch(error){library.delete(part.id);releaseMeshes(group,true);throw error;}
  report(part.name+' added to the '+partSlot+' library.');
}
async function importCharacter(files) {
  if(files.find(isCharacterFile)?.size>MAX_CAST_BYTES)throw new Error('Choose a source model under 256 MiB.');
  status('Reading character…',true);
  let template;
  try {
    const {name,format,bytes,warnings}=await prepareCharacter(files);
    if(bytes.byteLength>MAX_MODEL_BYTES)throw new Error('The embedded model exceeds 128 MiB.');
    const existing=project.parts.reduce((sum,part)=>sum+Math.floor(part.data.length*3/4)-(part.data.endsWith('==')?2:part.data.endsWith('=')?1:0),0);
    if(existing+bytes.length>MAX_CAST_BYTES)throw new Error('The cast would exceed 256 MiB of embedded assets.');
    template=await loadProjectModel(bytes);
    const id='character-'+crypto.randomUUID(),modelId='model-'+crypto.randomUUID();
    const asset={id:modelId,slot:'character',name,sourceFormat:format,data:asBase64(bytes)};
    const standard=standardIdentityInfo(template);
    const appearance={...defaultAppearance(),base:'imported',characterModel:modelId,...inferFitAxes(template),
      identityWeights:standard?.initial??{},faceFeatures:standard?.faceFeatures?.initial??{},
      faceAsymmetry:standard?.faceFeatures?.initialAsymmetry??{},facePaint:template.facePaintInitial??{}};
    const normalizedName=template.userData.sourceAsset?.extras?.aniNormalization?.model;
    const proposed=name.toLowerCase()==='character' && typeof normalizedName==='string' && normalizedName.trim() && normalizedName.length<=100 ? normalizedName.trim() : name;
    const names=new Set(project.characters.map(c=>c.name));let display=proposed,suffix=2;
    while(names.has(display))display=proposed+' '+suffix++;
    const character={id,name:display,appearance,seed:0,locks:defaultLocks()};
    library.set(modelId,template);
    try {
      commit({...project,activeId:id,parts:[...project.parts,asset],characters:[...project.characters,character]});
    } catch(error) { library.delete(modelId);throw error; }
    template=null;
    selectSection('body');setFrame('full');
    report(warnings.length?display+' imported. '+warnings.join(' '):display+' imported.',warnings.length>0);
  } catch(error) {
    if(template)releaseMeshes(template,true);
    status('Import did not finish');throw error;
  }
}
function chooseImport(files) {
  if(!files.length)return;
  const models=files.filter(isCharacterFile);
  if(models.length<=1){runFileAction(()=>importCharacter(files));return;}
  const companions=files.filter(file=>!isCharacterFile(file));
  folderSelection={models,companions};
  $('#folder-model-choice').replaceChildren(...models.map((file,index)=>new Option(file.webkitRelativePath||file.name,String(index))));
  $('#folder-model-dialog').showModal();
}
function exportProject() {
  nativeDownload(new Blob([JSON.stringify(project,null,2)],{type:'application/json'}),'AniCharacter cast.anichar');
  report('Project file saved with its cast and custom parts.');
}
function exportSources(appearance, slot) {
  const selected = slot ? [slots[slot]] : Object.values(slots);
  const mounted=selected.map(key=>library.get(appearance[key])).filter(Boolean);
  const credits=mounted.flatMap(part=>part.userData.partCredits??[]);
  const skinned = !slot || slot === 'garment' || slot === 'body';
  const builtIn = slot && slot !== 'accessory' && !appearance[slots[slot]];
  const source=skinned||builtIn?templates.get(appearance.base)?.source:null;
  const openParts=mounted.every(part=>part.userData.partCredits?.length&&part.userData.partCredits.every(credit=>isCc0(credit.source)));
  return {credits,source,allowDistribution:isCc0(source)&&openParts};
}
async function exportPart(slot) {
  const c=active(),built=assembleAvatar(c.appearance,library,templates);
  try {
    built.preview('rest',{});
    const name=c.name+' '+slot;
    const data=await exportCharacterPart(built,slot,{name,templePivot:built.templePivot,...exportSources(c.appearance,slot)});
    nativeDownload(new Blob([data],{type:'model/gltf-binary'}),cleanName(name)+'.glb');
    report(name+' exported as a separate GLB.');
  } finally { built.dispose(); }
}
async function exportCurrent(format) {
  const c=active();
  if(format==='recipe') {
    const recipe=await exportRecipe(project,c);
    nativeDownload(new Blob([JSON.stringify(recipe,null,2)],{type:'application/json'}),cleanName(c.name)+'.anirecipe');
    report('Saved character settings and part references.');
    return;
  }
  if(c.appearance.base==='imported'){
    const part=project.parts.find(p=>p.id===c.appearance.characterModel),template=library.get(part.id);
    if(format==='vrm'&&!template.userData.vrmMeta)throw new Error('Choose GLB for this source model.');
    const source=decodePartData(part.data,MAX_MODEL_BYTES);
    let data=source;
    if(standardIdentityInfo(template) || Object.entries(BODY_DEFAULTS).some(([key,value])=>c.appearance[key]!==value)){
      const built=assembleAvatar(c.appearance,library);
      try{data=exportImportedCharacter(source,built,template);}finally{built.dispose();}
    }
    nativeDownload(new Blob([data],{type:'model/gltf-binary'}),cleanName(c.name)+'.'+format);
    report(c.name+' exported as '+format.toUpperCase()+'.');return;
  }
  const built=assembleAvatar(c.appearance,library,templates);
  try{
    built.preview('rest',{});
    const data=await exportAvatar(built.root,{name:c.name,format,...exportSources(c.appearance)});
    nativeDownload(new Blob([data],{type:'model/gltf-binary'}),cleanName(c.name)+'.'+format);
    report(c.name+' exported as '+format.toUpperCase()+'.');
  }finally{built.dispose();}
}
function variation(mode) {
  const seedInput=$('#seed');
  const seed=mode==='apply'?Number(seedInput.value):crypto.getRandomValues(new Uint32Array(1))[0];
  if(mode==='apply'&&(!seedInput.value.trim()||!Number.isInteger(seed)||seed<0||seed>0xffffffff)){
    report('Enter a whole-number seed from 0 to 4294967295.',true);return;
  }
  const target=mode==='new'?duplicateCharacter(project,project.activeId):project;
  const c=active(target);
  commit(amended({seed,appearance:generateAppearance(c.appearance,seed,c.locks)},target));
}
function applyBodyPreset(name){
  if(!Object.hasOwn(BODY_PRESETS,name))return;
  commit(amended({appearance:{...active().appearance,...BODY_DEFAULTS,...BODY_PRESETS[name]}}));
}
function drawCreatorFaces(selected) {
  const body = $('#creator-body').value;
  const pack = bodyPack(body);
  const choices = pack ? pack.identities.map(name => [name, name]) :
    body === 'girush' ? [['original', 'Original face']] : Object.entries(studioFaces);
  drawChoices($('#creator-face'), choices, selected);
}
function openCreator() {
  const choices = bodyPacks.length ? bodyPacks.map(pack => [pack.id, pack.label]) :
    [['procedural', 'Studio body']];
  if (!bodyPacks.length && (templates.has('groza-v1') || globalThis.AniCharacterMmdPack)) choices.push(['groza-mmd', 'Groza · MMD']);
  const fallback = globalThis.AniCharacterFallbackPack;
  if (!bodyPacks.length && fallback?.load) choices.push(['girush', fallback.name]);
  drawChoices($('#creator-body'), choices, choices[0][0]);
  drawCreatorFaces();
  $('#create-error').hidden = true;
  $('#create-dialog').showModal();
}
function attachUi(){
  drawIcons();
  $('#part-nav').innerHTML=Object.entries(sections).filter(([k])=>k!=='variation').map(([key,label])=>'<button data-section="'+key+'" class="nav-item">'+icon(key)+'<span>'+esc(label)+'</span><span class="marker">'+icon('arrow')+'</span></button>').join('');
  document.addEventListener('click',event=>{
    const btn=event.target.closest('button');if(!btn||busy||!project)return;
    try{
      switch (btn.id) {
        case 'match-face': {
          if(!viewport)return;
          const appearance=active().appearance;
          let restoreCamera;
          function display(face) {
            avatar.setFaceShape({...appearance,...face});
            avatar.preview('rest',{});
          }
          openFaceMatch(avatar,appearance,{
            begin(){restoreCamera=viewport.beginFaceMatch();},
            display,
            yaw(degrees){viewport.setYaw(degrees);},
            select(site){viewport.setFaceLandmark(site);},
            handles:viewport.setSculptHandles,
            sculptVisible:viewport.setSculptVisible,
            cancelSculptDrag:viewport.cancelSculptDrag,
            finish(face){
              viewport.setSculptHandles([]);
              viewport.setFaceLandmark(null);
              restoreCamera();
              if(face)commit(amended({appearance:{...appearance,...face}}));
              else {avatar.setFaceShape(appearance);applyPreview();}
              $('#match-face')?.focus({preventScroll:true});
            },
          });
          return;
        }
        case 'sample-eye-preset':openPaintSample(applyEyePreset,true);return;
        case 'sample-face-paint':
          openPaintSample((key,value)=>{
            const paint={...active().appearance.facePaint,[key]:value};
            if(key==='cheekColor'&&!paint.cheekAmount)paint.cheekAmount=.5;
            if(key==='lipColor'&&!paint.lipAmount)paint.lipAmount=.6;
            patchTrait('facePaint',readFacePaint(paint));
          });
          return;
        case 'reset-face-paint':
          if(Object.keys(active().appearance.facePaint??{}).length)patchTrait('facePaint',{});
          return;
        case 'open-project': $('#project-file').click(); return;
        case 'create-character': openCreator(); return;
        case 'cancel-create': $('#create-dialog').close(); return;
        case 'import-character': $('#character-files').click(); return;
        case 'import-model-folder': $('#model-folder').click(); return;
        case 'use-folder-model': {
          const {models,companions}=folderSelection;
          const selected=models[Number($('#folder-model-choice').value)];
          $('#folder-model-dialog').close();
          runFileAction(()=>importCharacter([selected,...companions]));
          return;
        }
      }
      if(!project.activeId)return;
      if(btn.dataset.section)return selectSection(btn.dataset.section);
      if(btn.dataset.person){ if(btn.dataset.person!==project.activeId)commit({...project,activeId:btn.dataset.person},{record:false});return; }
      if(btn.dataset.frame)return setFrame(btn.dataset.frame);
      if(btn.dataset.standardIdentity&&avatar.standard)return patchTrait('identityWeights',selectIdentity(btn.dataset.standardIdentity,avatar.standard.names));
      if(avatar.standardHair?.styles.includes(btn.dataset.standardHair)){
        patchTrait('standardHair',btn.dataset.standardHair);
        $('#standard-hair-grid [aria-pressed="true"]')?.focus({preventScroll:true});
        return;
      }
      if(btn.dataset.faceRegion && Object.hasOwn(FACE_GROUPS,btn.dataset.faceRegion)){
        faceRegion=btn.dataset.faceRegion;
        for(const region of $('#inspector').querySelectorAll('[data-face-region]')){
          const selected=region.dataset.faceRegion===faceRegion;
          region.setAttribute('aria-pressed',String(selected));
          region.classList.toggle('selected',selected);
          document.getElementById(region.getAttribute('aria-controls')).hidden=!selected;
        }
        return;
      }
      if(btn.dataset.resetFace && avatar.standard?.faceFeatures){
        const controls=FACE_GROUPS[btn.dataset.resetFace], appearance=active().appearance;
        if(controls && Object.keys(controls).some(key=>Object.hasOwn(appearance.faceFeatures,key)||Object.hasOwn(appearance.faceAsymmetry,key))){
          const keep=values=>Object.fromEntries(Object.entries(values).filter(([key])=>!Object.hasOwn(controls,key)));
          commit(amended({appearance:{...appearance,faceFeatures:keep(appearance.faceFeatures),faceAsymmetry:keep(appearance.faceAsymmetry)}}));
        }
        return;
      }
      if(btn.dataset.choice)return patchTrait(btn.dataset.choice,btn.dataset.value);
      if(btn.dataset.import){partSlot=btn.dataset.import;$('#part-file').click();return;}
      if(btn.dataset.exportPart){runFileAction(()=>exportPart(btn.dataset.exportPart));return;}
      if(btn.dataset.bodyPreset)return applyBodyPreset(btn.dataset.bodyPreset);
      switch(btn.id){
        case 'reset-body':applyBodyPreset('Original');break;
        case 'toggle-fit':toggleFit();break;
        case 'reset-fit':patchTrait('fitLandmarks',{});break;
        case 'variation-tab':selectSection('variation');break;
        case 'duplicate':commit(duplicateCharacter(project,project.activeId));break;
        case 'rename':$('#character-name').value=active().name;$('#rename-dialog').showModal();$('#character-name').select();break;
        case 'cancel-rename':$('#rename-dialog').close();break;
        case 'undo':navigateHistory(history.past,history.future);break;
        case 'redo':navigateHistory(history.future,history.past);break;
        case 'save-project':exportProject();break;
        case 'export-avatar': {
          $('#export-name').textContent=active().name;
          const imported=active().appearance.base==='imported';
          const vrm=$('[name="export-format"][value="vrm"]');
          vrm.disabled=imported&&!library.get(active().appearance.characterModel)?.userData.vrmMeta;
          vrm.closest('label').hidden=vrm.disabled;
          vrm.closest('label').querySelector('b').textContent=imported?'VRM (source version)':'VRM 1.0';
          if(vrm.disabled&&vrm.checked)$('[name="export-format"][value="glb"]').checked=true;
          const attribution=exportSources(active().appearance);
          const groza=isGroza(attribution.source)||grozaInCredits(attribution.credits);
          const standardPrivate=imported&&library.get(active().appearance.characterModel)?.userData.sourceAsset?.extras?.aniStandard?.private===true;
          const notice=$('#source-terms');
          notice.hidden=!(groza||attribution.source||standardPrivate);
          if(standardPrivate)notice.textContent='Local study. The GLB contains donor-derived shapes and hairstyles. A recipe contains settings and part references.';
          else if(groza)notice.textContent='Groza by Sunborn Network Technology. PMX rigging by DesmondChan. The source terms specify noncommercial use and prohibit redistribution.';
          else if(attribution.source)notice.textContent=`${attribution.source.model} is a CC0 source by ${attribution.source.author}. ${attribution.allowDistribution?'VRM permissions allow commercial use and redistribution.':'Imported parts carry their own terms.'}`;
          $('#export-dialog').showModal();break; }
        case 'download-avatar':{
          const format=document.querySelector('input[name=export-format]:checked').value;
          $('#export-dialog').close();runFileAction(()=>exportCurrent(format));break;
        }
        case 'apply-seed':variation('apply');break;
        case 'new-variation':variation('new');break;
        case 'reroll':variation('reroll');break;
        case 'zoom-in':viewport?.zoomBy(.85);break;
        case 'zoom-out':viewport?.zoomBy(1.18);break;
        case 'reset-view':$('#camera-view').value='front';viewport?.setView('front');setFrame(frame);break;
        case 'grid':{const on=btn.getAttribute('aria-pressed')!=='true';btn.setAttribute('aria-pressed',String(on));viewport?.setGrid(on);break;}
        case 'reset-preview':preview={...neutralPreview};applyPreview();drawInspector();break;
      }
    }catch(error){report(error.message,true);}
  });
  $('#rename-form').addEventListener('submit',e=>{
    e.preventDefault();const name=$('#character-name').value.trim();if(!name)return;
    commit(amended({name}));$('#rename-dialog').close();
  });
  $('#camera-view').addEventListener('change',e=>viewport?.setView(e.target.value));
  $('#inspector').addEventListener('input',e=>{
    const input=e.target, key=input.dataset.trait??input.dataset.expression??input.dataset.faceFeature??input.dataset.facePaint;
    if(input.tagName==='SELECT')return;
    if(input.dataset.identityWeight && avatar.standard){
      const begin=gesture!==input;gesture=input;
      try{
        const weights=setIdentityWeight(active().appearance.identityWeights??{},input.dataset.identityWeight,Number(input.value),avatar.standard.names);
        patchTrait('identityWeights',weights,{record:begin,panel:false,roster:false});
        for(const control of document.querySelectorAll('[data-identity-weight]')){
          control.value=weights[control.dataset.identityWeight]??0;
          control.style.setProperty('--fill',(Number(control.value)*100)+'%');
          control.parentElement.querySelector('output').textContent=Math.round(Number(control.value)*100)+'%';
        }
        const remaining=1-Object.values(weights).reduce((sum,n)=>sum+n,0);
        for(const button of document.querySelectorAll('[data-standard-identity]')){const name=button.dataset.standardIdentity;const selected=name===avatar.standard.names[0]?remaining>1-1e-8:(weights[name]??0)>1-1e-8;button.classList.toggle('selected',selected);button.setAttribute('aria-pressed',String(selected));}
        const out=document.querySelector('[data-identity-residual]');if(out)out.textContent=Math.round(Math.max(0,remaining)*100)+'%';
      }catch(error){report(error.message,true);}return;
    }
    if(!key)return;
    const color=input.type==='color',value=color?input.value:Number(input.value);
    const out=$('#inspector [data-output="'+key+'"]');
    out.textContent=color?value.toUpperCase():displayValue(value,input.dataset.unit);
    if(!color)input.style.setProperty('--fill',((value-Number(input.min))/(Number(input.max)-Number(input.min))*100)+'%');
    if(input.dataset.expression){preview[key]=value;applyPreview();return;}
    const begin=gesture!==input;gesture=input;
    try{
      const edit={record:begin,panel:false,roster:false};
      if(input.dataset.faceFeature){
        const values=readFaceFeatures({...active().appearance.faceFeatures,[key]:value});
        patchTrait('faceFeatures',values,edit);
      }else if(input.dataset.facePaint){
        patchTrait('facePaint',readFacePaint({...active().appearance.facePaint,[key]:value}),edit);
      }else patchTrait(key,value,edit);
    }catch(error){report(error.message,true);}
  });
  $('#inspector').addEventListener('change',e=>{
    const el=e.target;gesture=null;
    try{
      if(el.id==='body-preset')applyBodyPreset(el.value);
      if(el.id==='fit-point'){selectedPoint=el.value;drawInspector();}
      if(el.id==='fit-up'||el.id==='fit-front')setFitAxis(el.id==='fit-up'?'fitUp':'fitFront',el.value);
      if(el.dataset.fitAxis!==undefined && el.value.trim()){
        const xyz=[...avatar.bodyShape.landmarks[selectedPoint]];
        xyz[Number(el.dataset.fitAxis)]=Number(el.value);placeLandmark(selectedPoint,xyz);
      }
      if(el.id==='eye-preset'&&el.value!=='')applyEyePreset(eyePresets()[Number(el.value)]);
      if(el.id==='standard-hair')patchTrait('standardHair',el.value);
      if(el.tagName==='SELECT'&&el.dataset.facePaint){
        patchTrait('facePaint',readFacePaint({...active().appearance.facePaint,[el.dataset.facePaint]:el.value}));
      }
      if(el.dataset.mount)patchTrait(el.dataset.mount,el.value||null);
      if(el.dataset.lock)commit(amended({locks:{...active().locks,[el.dataset.lock]:el.checked}}));
      if(el.id==='pose'){preview.pose=el.value;applyPreview();}
    }catch(error){report(error.message,true);}
  });
  $('#creator-body').addEventListener('change', () => drawCreatorFaces($('#creator-face').value));
  $('#create-dialog').addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  $('#create-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const body = $('#creator-body').value;
    const face = $('#creator-face').value;
    const fields = $('#create-fields');
    const problem = $('#create-error');
    fields.disabled = true;
    problem.hidden = true;
    const created = await runFileAction(async () => {
      try { await createCharacter(body, face); return true; }
      catch (error) { problem.textContent = error.message; problem.hidden = false; return false; }
    });
    fields.disabled = false;
    if (created) {
      $('#create-dialog').close();
      $('#part-nav .active')?.focus({ preventScroll: true });
    }
  });
  $('#studio-body-switch').addEventListener('change', e => {
    const id = e.target.value;
    if (id) runFileAction(async () => switchStandardBody(await loadBody(id))).then(drawBodySwitch);
  });
  $('#project-file').addEventListener('change',e=>{
    const file=e.target.files[0];e.target.value='';if(!file)return;
    runFileAction(async()=>{
      if(file.size>MAX_CAST_BYTES*1.4+12*1024*1024)throw new Error('Project files may contain up to 256 MiB of embedded assets.');
      let raw;
      try { raw=JSON.parse(await file.text()); } catch { throw new Error('The file is not a valid JSON cast or character recipe.'); }
      if(raw?.format==='AniCharacterRecipe'){
        const next=await addRecipe(project,raw,resolveInstalledRecipe);
        await loadArchivedTemplates([active(next)]);
        const installed = next.parts.find(part => part.slot === 'character' && !library.has(part.id));
        if (installed) await commitWithModel(next, installed);
        else commit(next);
        report('Added '+active().name+' to the cast.');
      }else{
        const next=await upgradeSavedStandard(parseProject(raw));await openCast(next);preserveStoredCast=false;scheduleSave();report('Opened '+file.name+'.');
      }
    });
  });
  $('#part-file').addEventListener('change',e=>{
    const file=e.target.files[0];e.target.value='';if(file)runFileAction(()=>importPart(file));
  });
  for(const input of [$('#character-files'),$('#model-folder')])input.addEventListener('change',e=>{
    const files=[...e.target.files];e.target.value='';chooseImport(files);
  });
  $('#folder-model-dialog').addEventListener('close',()=>{folderSelection=null;});
  document.addEventListener('keydown',e=>{
    if(!project||busy||document.querySelector('dialog[open], .layout.matching')||!e.ctrlKey&&!e.metaKey)return;
    const key=e.key.toLowerCase();
    if(key==='s'&&project.activeId){e.preventDefault();exportProject();}
    if(key==='o'){e.preventDefault();$('#project-file').click();}
    if(key==='z'&&!['text','number'].includes(e.target.type)){e.preventDefault();navigateHistory(e.shiftKey?history.future:history.past,e.shiftKey?history.past:history.future);}
  });
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&project)persistNow();});
}
const installedBodies = new Map();
async function readInstalledBody(pack) {
  const file = await pack.load();
  if (file.size > MAX_MODEL_BYTES) throw new Error('The installed body is too large.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha = await digestBytes(bytes);
  if (sha !== pack.sha256 || sha === OLD_STANDARD_SHA) throw new Error(`${pack.label} has changed. Rebuild the studio to update the body library.`);
  const template = await loadCharacter(bytes);
  try {
    const spec = template.userData.sourceAsset?.extras?.aniStandard;
    const identity = standardIdentityInfo(template);
    if (spec?.bodyVariant !== 'unclothed' || !identity) throw new Error(`${pack.label} is missing its face library.`);
    const bareHair = spec.hair?.styles?.includes(spec.hair.bare) ? spec.hair.bare : null;
    return { id: pack.id, name: pack.name, label: pack.label, data: asBase64(bytes), identity, bareHair, axes: inferFitAxes(template), sha };
  } finally { releaseMeshes(template,true); }
}
function loadBody(id) {
  const pack = bodyPack(id);
  if (!pack) return Promise.resolve(null);
  if (!installedBodies.has(id)) {
    installedBodies.set(id, readInstalledBody(pack).catch(error => { installedBodies.delete(id); throw error; }));
  }
  return installedBodies.get(id);
}
const installedStandard = () => loadBody('stylized');
const fixedBody = () => loadBody('fixed');

function newModelPart(body) {
  return { id: 'model-' + crypto.randomUUID(), name: body.name, slot: 'character', sourceFormat: 'glb', data: body.data };
}
async function installedPart(body) {
  if (body.id) return project.parts.find(part => library.get(part.id)?.userData.installedBody === body.id);
  for (const part of project.parts) {
    if (part.slot === 'character' && await recipePartDigest(part) === body.sha) return part;
  }
}
async function commitWithModel(next, part, installedId) {
  if (library.has(part.id)) { commit(next); return; }
  const candidate = parseProject(next);
  const template = await loadProjectModel(decodePartData(part.data, MAX_MODEL_BYTES), installedId);
  library.set(part.id, template);
  try { commit(candidate); }
  catch (error) { library.delete(part.id); releaseMeshes(template, true); throw error; }
}
async function switchStandardBody(body) {
  if (!body) throw new Error('This body is not installed.');
  if (!avatar.standard || !sameIdentities(avatar.standard.names, body.identity.names)) {
    throw new Error('Choose a body that supports the current character’s faces.');
  }
  const existing = await installedPart(body);
  const appearance = active().appearance;
  if (existing?.id === appearance.characterModel) return;
  const part = existing ?? newModelPart(body);
  const next = amended({ appearance: { ...appearance, ...body.axes, fitLandmarks: {}, characterModel: part.id } });
  if (!existing) next.parts = [...next.parts, part];
  await commitWithModel(next, part, body.id);
}
let fallbackBodyPromise;
function fallbackBody() {
  if(!fallbackBodyPromise)fallbackBodyPromise=(async()=>{
    const pack=globalThis.AniCharacterFallbackPack;
    if(typeof pack?.load!=='function')return null;
    const file=await pack.load();
    if(file.size>MAX_MODEL_BYTES)throw new Error('The portable body is too large.');
    const bytes=new Uint8Array(await file.arrayBuffer()),data=asBase64(bytes);
    const template=await loadCharacter(bytes);
    try{
      if(!isCc0(template.userData.sourceAsset?.extras?.source))throw new Error('The portable body is missing its source notice.');
      return {data,identity:null,axes:inferFitAxes(template),sha:await digestBytes(bytes),name:pack.name,label:pack.name};
    }finally{releaseMeshes(template,true);}
  })().catch(error=>{fallbackBodyPromise=null;throw error;});
  return fallbackBodyPromise;
}
async function defaultInstalledBody() {
  for (const pack of bodyPacks) {
    try { return await loadBody(pack.id); }
    catch (error) { report(error.message, true); }
  }
  return null;
}
async function newBodySource() {
  return await defaultInstalledBody() ?? fallbackBody();
}
function newCharacter(name, appearance) {
  return { id: 'character-' + crypto.randomUUID(), name, seed: 0, locks: defaultLocks(), appearance };
}
function availableName(base, numbered = false) {
  const used = new Set(project.characters.map(character => character.name));
  let suffix = numbered ? 1 : 2;
  let name = numbered ? `${base} ${suffix++}` : base;
  while (used.has(name)) name = `${base} ${suffix++}`;
  return name;
}
async function createCharacter(body, face) {
  const name = availableName('Character', true);
  const pack = bodyPack(body);
  if (pack) return addInstalledStandard(await loadBody(pack.id), { name, face, preset: BODY_PRESETS[body] });
  if (body === 'girush') return addInstalledStandard(await fallbackBody(), { name });
  if (!Object.hasOwn(studioFaces, face)) throw new Error('Choose a face.');
  let appearance;
  if (body === 'groza-mmd') {
    if (!templates.has('groza-v1') && !await loadGrozaPack()) throw new Error('The Groza MMD body is unavailable.');
    appearance = makeProject('groza-v1', templates.get('groza-v1').palette).characters[0].appearance;
  } else {
    if (body !== 'procedural') throw new Error('Choose a body.');
    appearance = { ...defaultAppearance(), ...BODY_PRESETS[body] };
  }
  const character = newCharacter(name, { ...appearance, head: face });
  commit({ ...project, activeId: character.id, characters: [...project.characters, character] });
  selectSection('body');
  setFrame('full');
}
async function addInstalledStandard(installed, { reuse = false, name, face, preset } = {}) {
  if (!installed) throw new Error('This body is not installed.');
  const existingPart = await installedPart(installed);
  if (reuse && existingPart) {
    const candidates=project.characters.filter(c=>c.appearance.characterModel===existingPart.id);
    const existing=candidates.find(c=>c.name===installed.label) ?? candidates.find(c=>c.id===project.activeId) ?? candidates[0];
    if (existing) {
      if (existing.id!==project.activeId) commit({...project,activeId:existing.id},{record:false});
      selectSection('body');setFrame('full');
      return;
    }
  }
  const part = existingPart ?? newModelPart(installed);
  const identity = installed.identity;
  const character = newCharacter(name ?? availableName(installed.label), {
    ...defaultAppearance(), ...preset, ...installed.axes, base: 'imported', characterModel: part.id,
    identityWeights: face ? selectIdentity(face, identity.names) : { ...identity?.initial },
    faceFeatures: face ? {} : { ...identity?.faceFeatures?.initial },
    faceAsymmetry: face ? {} : { ...identity?.faceFeatures?.initialAsymmetry },
    standardHair: installed.bareHair ?? null,
  });
  const parts = existingPart ? project.parts : [...project.parts, part];
  await commitWithModel({ ...project, parts, characters: [...project.characters, character], activeId: character.id }, part, installed.id);
  selectSection('body');
  setFrame('full');
}
async function upgradeSavedStandard(candidate) {
  if(typeof globalThis.AniCharacterStandardPack?.load==='function') candidate=await upgradeInstalledStandard(candidate,recipePartDigest,async()=> (await installedStandard())?.data ?? null);
  if(typeof globalThis.AniCharacterFixedBodyPack?.load==='function') candidate=await upgradeInstalledFixedBody(candidate,recipePartDigest,async()=> (await fixedBody())?.data ?? null);
  return candidate;
}
async function resolveInstalledRecipe(expected, parts) {
  if (expected.slot !== 'character') return null;
  const pack = bodyPacks.find(body => body.sha256 === expected.sha256);
  if (pack) return newModelPart(await loadBody(pack.id));
  let legacy;
  const legacyLoader = source => async () => (legacy = await source());
  const existing = await resolveLegacyStandardRecipe(expected, parts, recipePartDigest, legacyLoader(installedStandard), legacyLoader(fixedBody));
  if (existing || legacy) return existing ?? newModelPart(legacy);
  if (expected.name === globalThis.AniCharacterFallbackPack?.name) {
    const portable = await fallbackBody();
    if (portable?.sha === expected.sha256) return newModelPart(portable);
  }
  return null;
}
async function openStandardExample() {
  const pack=globalThis.AniCharacterStandardPack;
  if (location.hash!=='#all-eight' || !pack?.example) return false;
  const recipe=pack.example, source=recipe.parts.find(p=>p.slot==='character');
  if (!source) return false;
  let installed;
  for (const part of project.parts) {
    if (part.slot==='character' && library.get(part.id)?.userData.sourceAsset?.extras?.aniStandard &&
        await recipePartDigest(part)===source.sha256) { installed=part; break; }
  }
  const existing=installed && project.characters.find(c=>c.name===recipe.name && c.appearance.characterModel===installed.id);
  if (existing) {
    if (project.activeId!==existing.id) commit({...project,activeId:existing.id},{record:false});
  } else {
    if (!installed) await importCharacter([await pack.load()]);
    commit(await addRecipe(project,recipe));
  }
  return true;
}
async function installBase(id,label,pack) {
  if(pack?.id!==id||!pack.source?.terms)throw new Error('Invalid source pack for '+label+'.');
  if(id!=='groza-v1'&&!isCc0(pack.source))throw new Error('Missing source notice for '+label+'.');
  const template=await loadMmdTemplate(decodePartData(pack.data,MAX_MODEL_BYTES));
  template.source=pack.source;template.baseId=id;template.label=label;
  const fallback=id==='groza-v1'?makeProject(id).characters[0].appearance:OPEN_BASELINE;
  template.palette=Object.fromEntries(paletteKeys.map(k=>[k,pack.palette?.[k]??fallback[k]]));
  templates.set(id,template);
}
async function loadGrozaPack() {
  const pack = globalThis.AniCharacterMmdPack;
  if (!pack) return false;
  await installBase('groza-v1', 'Groza · MMD', pack);
  delete globalThis.AniCharacterMmdPack;
  return true;
}
async function loadArchivedTemplates(characters) {
  for(const id of new Set(characters.map(c=>c.appearance.base))){
    if(templates.has(id))continue;
    if (id === 'groza-v1') { await loadGrozaPack(); continue; }
    if(!retiredPacks.has(id))continue;
    const [key,label,file]=retiredPacks.get(id);
    const script=document.createElement('script');
    script.src=new URL(file,document.baseURI).href;
    try{
      await new Promise((resolve,reject)=>{
        script.onload=resolve;
        script.onerror=()=>reject(Error('Open this saved '+label+' character in the original AniCharacter workspace to load its archived base.'));
        document.head.append(script);
      });
      await installBase(id,label,globalThis[key]);
    }finally{script.remove();delete globalThis[key];}
  }
}
async function openLinkedBody() {
  const id = bodyLinks.get(location.hash);
  await addInstalledStandard(await (id ? loadBody(id) : newBodySource()), { reuse: true });
}
function followPresetLink() {
  if (bodyLinks.has(location.hash)) return runFileAction(openLinkedBody);
  if (location.hash === '#all-eight') return runFileAction(async () => {
    if (await openStandardExample()) { selectSection('face'); setFrame('portrait'); }
  });
}
async function start(){
  attachUi();
  try{viewport=createViewport($('#view'));viewport.setGrid(false);viewport.setTick(()=>{if(preview.pose==='turn'&&$('#match-workspace').hidden)applyPreview();});}
  catch{const err=$('#problem');err.textContent='The 3D viewport needs WebGL 2. Enable hardware acceleration or open the editor in a current desktop browser.';err.hidden=false;}
  let restored=false;
  let existingParts=[];
  try{const previous=await restoreLocal();if(previous){
    const parsed=parseProject(previous);
    const current=withoutRetiredStarters(parsed);
    if(current.characters.length){
      let upgraded=current;try{upgraded=await upgradeSavedStandard(current);}catch(error){report('The installed base could not be updated. '+error.message,true);}
      await openCast(upgraded);restored=true;if(upgraded!==parsed)scheduleSave();
    }else{existingParts=current.parts;}
  }}
  catch(error){preserveStoredCast=true;report('Your previous cast is still saved. '+error.message,true);}
  if (!restored) await openCast(emptyProject(existingParts));
  const bodyFirst = !restored || (active().appearance.base === 'imported' && !avatar.standard);
  if (restored) selectSection(bodyFirst ? 'body' : 'face');
  setFrame(bodyFirst ? 'full' : 'portrait');
  status(preserveStoredCast?'Use Save project':restored?'Saved locally':'Ready');
  await followPresetLink();
  window.addEventListener('hashchange', followPresetLink);
  $('#open-project').disabled = $('#create-character').disabled = false;
  document.documentElement.dataset.ready='true';
}
start().catch(error=>{const problem=$('#problem');problem.hidden=false;problem.textContent=error.message;status('Could not open studio',true);});



