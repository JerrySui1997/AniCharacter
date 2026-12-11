import { eyePresets } from './face/eye-presets.mjs';
import { BODY_DEFAULTS, BODY_GROUPS, BODY_PRESETS, FIT_POINTS } from './body/traits.mjs';
import { FACE_GROUPS } from './face/controls.mjs';
import { irisShapes, pupilShapes, paintDefaults, paintRanges } from './face/paint-controls.mjs';

const paths = {
  brand:'M4 17 9.5 5l4 10m-7.5-3h8M12 18l6-12 2.2 6.6m-6 5.4 6.1-2.1', folder:'M3 7h6l2 2h10v9H3z M3 7V5h6l2 2',save:'M4 4h13l3 3v13H4z M8 4v6h8V4 M8 20v-6h8v6',export:'M12 15V3m-4 4 4-4 4 4M5 12v7h14v-7',
  face:'M5 11c0-5 2-8 7-8s7 3 7 8c0 6-4 10-7 10S5 17 5 11z M8 11h2m4 0h2m-6 5q2 1 4 0',
  hair:'M4 17c-1-8 1-13 8-14 7 0 9 6 8 13l-3 4-1-9-4 5 1-7-5 5 1 6z',
  wardrobe:'M8 3 3 6l-2 6 4 2 2-4v11h10V10l2 4 4-2-2-6-5-3q-4 4-8 0z',
  accessory:'m12 3 2.4 5.2 5.6.8-4 4 1 5.6-5-2.7-5 2.7 1-5.6-4-4 5.6-.8z',
  pose:'M12 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4z M5 9l7 2 7-4m-7 4v4m0-1-5 7m5-7 6 6',
  dice:'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M7 7h.4m4.4 5h.4m4.4 5h.4m-.4-10h.4M7 17h.4',
  arrow:'m9 5 7 7-7 7',edit:'m4 16 11-11 4 4L8 20l-5 1z M12.5 7.5l4 4',copy:'M8 8h12v12H8z M5 16H3V3h13v2',
  undo:'M8 4 3 9l5 5 M4 9h10c4 0 6 3 6 7',redo:'m16 4 5 5-5 5m4-5H10c-4 0-6 3-6 7',
  portrait:'M4 8V4h4m8 0h4v4M4 16v4h4m8 0h4v-4 M12 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6z M7 18q5-7 10 0',
  body:'M12 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4z M7 10l5-2 5 2m-5-2v6m0-1-3 8m3-8 3 8',
  orbit:'M3 13c1-4 6-8 11-8s8 3 6 6-7 7-12 7-6-3-5-5z M12 11h.1m5 7 3 1-1-3',
  frame:'M3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5', grid:'M4 4h16v16H4z M4 10h16m-16 5h16M10 4v16m5-16v16',plus:'M12 4v16M4 12h16',minus:'M4 12h16',close:'m5 5 14 14m0-14L5 19'
};
export const icon = key => '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+ (paths[key] || '') +'"/></svg>';
export function drawIcons(root=document) { for (const node of root.querySelectorAll('[data-icon]')) node.innerHTML=icon(node.dataset.icon); }
export const esc = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const sections = {body:'Body',face:'Face',hair:'Hairstyle',wardrobe:'Wardrobe',accessory:'Accessories',pose:'Pose & expression',variation:'Variation studio'};
const studioHair = {sweep:'Swept fringe',bob:'Bob',crop:'Short crop'};
const grozaHair = {sweep:'Full ponytail',bob:'Short ponytail',crop:'Pinned up'};
export const poses = {relaxed:'Relaxed',raised:'Arms raised',lean:'Forward lean',turn:'Head turn',rest:'T-pose'};
const headNames={round:'Soft',angular:'Angular'};
const fabrics={solid:'Solid',stripe:'Stripe',check:'Check'};
const clothing={jacket:'Cropped jacket',shirt:'Shirt'};
const grozaClothing={jacket:'Layered dress',shirt:'Base dress'};
const openHair={sweep:'Original cut',bob:'Shorter',crop:'Cropped'};
const openClothing={jacket:'Original fit',shirt:'Close fit'};
const openBase=a=>a.base==='open-v1'||a.base==='amarillo-v1';
export const hairNames = a => openBase(a)?openHair:a.base==='groza-v1'?grozaHair:studioHair;
export const outfitNames = a => openBase(a)?openClothing:a.base==='groza-v1'?grozaClothing:clothing;

function options(values,active) {
  return Object.entries(values).map(([id,name])=>'<option value="'+esc(id)+'"'+(id===active?' selected':'')+'>'+esc(name)+'</option>').join('');
}
function choices(key,values,current) {
  return '<div class="choice-group">'+Object.entries(values).map(([id,name])=>'<button type="button" data-choice="'+key+'" data-value="'+esc(id)+'" aria-pressed="'+(id===current)+'" class="'+(id===current?'selected':'')+'">'+esc(name)+'</button>').join('')+'</div>';
}
function standardHairstyles(hair) {
  if (!hair?.styles.length) return '<p class="hint">This character has no interchangeable hairstyles.</p>';
  if (!Object.keys(hair.thumbnails ?? {}).length) {
    return '<select id="standard-hair" class="wide-select" aria-label="Hairstyle">'+options(Object.fromEntries(hair.styles.map(name=>[name,name])),hair.selected)+'</select>';
  }
  function card(style, thumbnail) {
    const image = thumbnail ? '<img alt="" width="240" height="240" src="'+esc(thumbnail)+'">' : '';
    return '<button type="button" class="hair-style'+(style===hair.bare?' hair-none':'')+'" data-standard-hair="'+esc(style)+'" aria-pressed="'+(style===hair.selected)+'">'+
      image+'<span>'+esc(style===hair.bare?'No hair':style)+'</span></button>';
  }
  const cards = hair.styles.filter(style=>style!==hair.bare).map(style=>card(style,hair.thumbnails[style])).join('');
  return '<div id="standard-hair-grid" class="hair-grid" role="group" aria-label="Hairstyle">'+cards+
    (hair.styles.includes(hair.bare)?card(hair.bare):'')+'</div>';
}
function block(name,inner,first=false) {
  return '<section class="control-block'+(first?' first':'')+'"><h3 class="control-title">'+name+'</h3>'+inner+'</section>';
}
function range(key,label,value,{min=0,max=1,step=.01,kind='trait',unit='percent'}={}) {
  const percent=max===min?50:(value-min)/(max-min)*100;
  return '<label class="range-field"><span class="range-heading"><span>'+label+'</span><output data-output="'+key+'">'+displayValue(value,unit)+'</output></span><input type="range" aria-label="'+label+'" data-'+kind+'="'+key+'" data-unit="'+unit+'" min="'+min+'" max="'+max+'" step="'+step+'" value="'+value+'" style="--fill:'+percent+'%"'+(min===max?' disabled':'')+'></label>';
}
export function displayValue(value,unit) {
  if(unit==='face') {
    const amount = Math.round(value * 100);
    return amount === 0 ? 'Neutral' : (amount > 0 ? '+' : '−') + Math.abs(amount);
  }
  if(unit==='mm') return Math.round(value*1000)+' mm';
  if(unit==='degrees') return Math.round(value)+'°';
  if(unit==='scale') return Number(value).toFixed(2)+'×';
  if(unit==='body') {
    const offset = Math.round((value - .5) * 200);
    return offset === 0 ? 'Neutral' : offset > 0 ? '+' + offset : '−' + Math.abs(offset);
  }
  return Math.round(value*100)+'%';
}
function color(key,label,a,kind='trait'){
  return '<label class="color-row"><span>'+label+'</span><span class="chip-value"><span data-output="'+key+'">'+esc(a[key].toUpperCase())+'</span><input type="color" aria-label="'+label+'" data-'+kind+'="'+key+'" value="'+esc(a[key])+'"></span></label>';
}

function facePaintPanel(paint) {
  const values={...paintDefaults,...paint};
  const swatch=(key,label)=>color(key,label,values,'face-paint');
  const slider=(key,label,unit='percent')=>{
    const [min,max]=paintRanges[key];
    return range(key,label,values[key],{kind:'face-paint',min,max,unit,step:unit==='degrees'?1:.01});
  };
  const shape=(key,label,choices)=>'<label class="field-label">'+label+
    '<select class="wide-select" data-face-paint="'+key+'">'+options(choices,values[key])+'</select></label>';
  const group=(name,inner)=>'<details class="body-group"><summary>'+name+'</summary>'+inner+'</details>';
  return block('Face paint','<button class="secondary" id="sample-face-paint">Sample from picture</button>'+
    group('Eye preset library','<button class="secondary" id="sample-eye-preset">Sample iris, brow or lashes</button>'+
      '<label class="field-label">Apply preset<select id="eye-preset" class="wide-select"><option value="">Choose a preset</option>'+
      options(Object.fromEntries(eyePresets().map((p,i)=>[i,p.name+' ('+p.kind+')'])),null)+'</select></label>')+
    group('Complexion',swatch('skinTone','Skin tone')+swatch('cheekColor','Cheek color')+slider('cheekAmount','Cheek strength')+
      swatch('lipColor','Lip color')+slider('lipAmount','Lip strength'))+
    group('Iris and pupil',(paint?.irisArtwork?slider('irisArtworkMix','Reference paint strength'):'')+shape('irisShape','Iris shape',irisShapes)+swatch('irisColor','Iris color')+
      swatch('rimColor','Iris rim color')+slider('irisScale','Iris coverage')+slider('irisAspect','Iris width')+
      slider('irisTurn','Iris rotation','degrees')+slider('irisRim','Iris rim thickness')+slider('irisFibers','Iris fibers')+slider('irisVariation','Fiber and ring variation')+
      slider('irisDepth','Upper shadow and reflection')+swatch('irisReflectionColor','Reflection color')+
      slider('irisTransmission','Transmitted light')+slider('irisGlaze','Glass reflections')+slider('irisGlow','Lower glow')+swatch('irisGlowColor','Glow color')+slider('irisHalo','Pupil halo')+
      swatch('irisRingColor','Inner iris ring color')+slider('irisRingStrength','Inner ring strength')+
      slider('irisRingRadius','Inner ring radius')+slider('irisRingFeather','Inner ring softness')+
      shape('pupilShape','Pupil shape',pupilShapes)+swatch('pupilColor','Pupil color')+slider('pupilScale','Pupil size')+
      slider('pupilAspect','Pupil width')+slider('pupilTurn','Pupil rotation','degrees')+
      swatch('scleraColor','Eye white')+slider('catchlight','Catchlight strength')+slider('catchlightHardness','Catchlight edge hardness'))+
    group('Brows and lashes',swatch('browColor','Brow color')+swatch('lashColor','Lash color'))+
    '<button class="utility" id="reset-face-paint">Reset face paint</button>');
}
const mountKeys={head:'customHead',hair:'customHair',garment:'customGarment',accessory:'accessory'};
function partExport(slot,label=slot) {
  return '<button class="utility export-part" type="button" data-export-part="'+slot+'">'+icon('export')+'Export '+label+' GLB</button>';
}
function library(slot,p,a){
  const key=mountKeys[slot];
  const base=slot==='accessory'?'None':'Built-in';
  let select='<select class="wide-select" aria-label="'+slot+' library" data-mount="'+key+'"><option value="">'+base+'</option>';
  for(const part of p.parts.filter(x=>(x.slot??'accessory')===slot))select+='<option value="'+esc(part.id)+'"'+(part.id===a[key]?' selected':'')+'>'+esc(part.name)+'</option>';
  return select+'</select><div class="part-actions"><button class="utility" type="button" data-import="'+slot+'">+ Import '+(slot==='garment'?'fitted garment':slot)+' GLB</button>'+
    (slot!=='accessory'||a.accessory?partExport(slot):'')+'</div>';
}
function activeHead(a,slot){
  return '<p class="hint">Using the '+slot+' from your imported library. Select Built-in to edit the starter shapes.</p>';
}

const axes = {Y:'+Y', Z:'+Z', X:'+X', '-Y':'−Y', '-Z':'−Z', '-X':'−X'};

function modelFitting(appearance, ui) {
  const selected = Object.hasOwn(FIT_POINTS, ui.selectedPoint) ? ui.selectedPoint : Object.keys(FIT_POINTS)[0];
  const position = ui.landmarks?.[selected];
  const axisSelect = (id, label, value) =>
    '<label class="fit-field"><span>' + label + '</span><select class="wide-select" id="' + id + '">' + options(axes, value) + '</select></label>';
  const orientation = '<div class="fit-orientation">' +
    axisSelect('fit-up', 'Source up', appearance.fitUp ?? 'Y') +
    axisSelect('fit-front', 'Source forward', appearance.fitFront ?? 'Z') + '</div>';
  const manualCount = Object.keys(appearance.fitLandmarks ?? {}).filter(id => Object.hasOwn(FIT_POINTS, id)).length;
  const status = [ui.fitMode, manualCount ? manualCount + ' manually placed' : ''].filter(Boolean).join(' · ');
  const toggle = '<button type="button" id="toggle-fit" class="' + (ui.fitting ? 'primary' : 'secondary') +
    ' fit-toggle" aria-expanded="' + Boolean(ui.fitting) + '" aria-controls="fit-editor">' + icon('pose') +
    (ui.fitting ? 'Finish fitting' : 'Edit fit landmarks') + '</button>';
  let editor = '';
  if (ui.fitting) {
    const coordinates = ['X', 'Y', 'Z'].map((axis, index) => {
      const value = position?.[index];
      return '<label class="fit-field"><span>' + axis + '</span><input type="number" inputmode="decimal" step="0.001" ' +
        'aria-label="' + axis + ' position in meters" data-fit-axis="' + index + '" value="' +
        (Number.isFinite(value) ? Number(value.toFixed(3)) : '') + '"></label>';
    }).join('');
    editor = '<label class="fit-field"><span>Landmark</span><select class="wide-select" id="fit-point">' +
      options(FIT_POINTS, selected) + '</select></label>' +
      '<p class="hint">Click to place the joint on the original model. Use Front for width and height, then Profile for depth. Left and right follow the character.</p>' +
      '<fieldset class="fit-position"><legend>Position in meters</legend><div class="fit-coordinates">' + coordinates + '</div></fieldset>' +
      '<button type="button" class="utility" id="reset-fit">Restore automatic landmarks</button>';
  }
  return block('Model fit', (status ? '<p class="fit-status">' + esc(status) + '</p>' : '') + orientation + toggle + '<div id="fit-editor"' +
    (ui.fitting ? '' : ' hidden') + '>' + editor + '</div>', true);
}

function bodyPanel(appearance, ui) {
  const imported = appearance.base === 'imported';
  if (imported && ui.fitting) return modelFitting(appearance, ui);
  const available = Object.fromEntries(Object.keys(BODY_PRESETS).filter(name => name !== 'Original').map(name => [name, name]));
  const heading = '<div class="body-intro"><div class="preset-heading"><label for="body-preset">Apply a body preset</label>' +
    '<button class="utility" type="button" id="reset-body">Reset proportions</button></div>' +
    '<select class="wide-select" id="body-preset"><option value="" disabled selected>Choose a preset…</option>' +
    options(available, '') + '</select><p class="hint">Each slider centers on the original proportions.</p></div>';
  const groups = Object.entries(BODY_GROUPS).map(([title, traits]) => {
    const sliders = Object.entries(traits).map(([key, label]) =>
      range(key, label, appearance[key] ?? BODY_DEFAULTS[key], {unit:'body'})).join('');
    return '<details class="body-group" open><summary>' + esc(title) + '</summary><div>' + sliders + '</div></details>';
  }).join('');
  return (imported ? modelFitting(appearance, ui) : '') + heading + groups;
}

function facialFeatures(values, asymmetry, selected = 'Eyes') {
  const buttons = [], panels = [];
  for (const [group, controls] of Object.entries(FACE_GROUPS)) {
    const active = group === selected, id = 'face-region-' + buttons.length;
    buttons.push('<button type="button" data-face-region="' + esc(group) + '" aria-pressed="' + active +
      '" aria-controls="' + id + '" class="' + (active ? 'selected' : '') + '">' + esc(group) + '</button>');
    const sliders = Object.entries(controls).map(([key, label]) => {
      const limit=1-Math.abs(asymmetry[key]??0);
      return range(key,label,values[key]??0,{min:-limit,max:limit,step:limit===1?.01:'any',kind:'face-feature',unit:'face'});
    }).join('');
    panels.push('<div id="' + id + '" role="group" aria-label="' + esc(group) + '" data-face-controls="' + esc(group) + '"' +
      (active ? '' : ' hidden') + '>' + sliders + '<button type="button" class="utility" data-reset-face="' + esc(group) +
      '">Reset ' + esc(group.toLowerCase()) + '</button></div>');
  }
  return block('Facial features', '<p class="hint">Both sides move together. Neutral follows your current face mix.</p>' +
    '<div class="choice-group face-regions" role="group" aria-label="Facial region">' + buttons.join('') + '</div>' + panels.join(''));
}

export function inspector(section,project,character,preview,templates=new Map(),bodyUi={}) {
  const a=character.appearance;
  const mmd=a.base==='groza-v1';
  const hiyori=a.base==='hiyori-v1';
  const imported=a.base==='imported';
  const standard=imported && bodyUi.standard;
  if(imported && !standard && section!=='variation') section='body';
  let inner='';
  if(section==='body'){
    inner=bodyPanel(a,bodyUi);
  } else if(section==='face' && standard){
    const weights=a.identityWeights ?? {};
    const total=standard.names.slice(1).reduce((sum,name)=>sum+(weights[name]??0),0);
    const endpoint=standard.names.map((name,index)=>{const selected=index===0?total<1e-8:(weights[name]??0)>1-1e-8;return '<button type="button" class="'+(selected?'selected':'')+'" aria-pressed="'+selected+'" data-standard-identity="'+esc(name)+'">'+esc(name)+'</button>';}).join('');
    const sliders=standard.names.slice(1).map(name=>'<label class="range-field"><span class="range-heading"><span>'+esc(name)+'</span><output>'+Math.round((weights[name]??0)*100)+'%</output></span><input type="range" data-identity-weight="'+esc(name)+'" aria-label="'+esc(name)+' blend" min="0" max="1" step="0.01" value="'+(weights[name]??0)+'" style="--fill:'+((weights[name]??0)*100)+'%"></label>').join('');
    inner=block('Choose a face', '<div class="choice-group identity-endpoints">'+endpoint+'</div>',true)+
      (standard.faceFeatures ? '<button class="secondary" id="match-face">Match face from pictures</button>' + facialFeatures(a.faceFeatures ?? {}, a.faceAsymmetry ?? {}, bodyUi.faceRegion) : '')+
      block('Mix faces','<p class="hint">'+esc(standard.names[0])+' share: <span data-identity-residual>'+Math.round(Math.max(0,1-total)*100)+'%</span>. Increasing one blend reduces the others proportionally when needed.</p>'+sliders)+
      (bodyUi.facePaint ? facePaintPanel(a.facePaint) : '');
  } else if(section==='hair' && standard){
    inner=standardHairstyles(bodyUi.standardHair);
  } else if(section==='face'){
    if(hiyori&&!a.customHead){
      inner=block('Identity blendshapes',range('jaw','Jaw taper',a.jaw)+range('eyeSize','Eye width',a.eyeSize)+range('browTilt','Brow tilt',a.browTilt)+range('pupilSize','Pupil size',a.pupilSize))+block('Colors',color('skinColor','Skin',a)+color('eyeColor','Iris',a));
    } else if(!a.customHead){
      inner=block('Face recipe',choices('head',headNames,a.head))+block('Identity blendshapes',
        range('jaw','Jaw taper',a.jaw)+range('eyeSize','Eye width',a.eyeSize)+range('browTilt','Brow tilt',a.browTilt)+range('pupilSize','Pupil size',a.pupilSize))+
        block('Colors',color('skinColor','Skin',a)+color('eyeColor','Iris',a));
    } else inner=activeHead(a,'head');
    inner+=block('Head library',library('head',project,a));
  } else if(section==='hair'){
    if(hiyori&&!a.customHair) inner=block('Hair color',color('hairColor','Hair',a));
    else if(!a.customHair) inner=block('Hairstyle',choices('hair',hairNames(a),a.hair),true)+block('Leading lock',range('fringe','Fringe length',a.fringe))+
      block('Colors',color('hairColor','Hair',a)+color('hairAccent','Highlight',a));
    else inner=activeHead(a,'hairstyle');
    inner+=block('Hair library',library('hair',project,a));
  } else if(section==='wardrobe'){
    if(hiyori){
      inner=block('Source outfit','<p class="hint">The original outfit is retained.</p>');
      inner+='<p class="hint">Custom fitted clothing is not yet available for this source rig.</p>';
    } else {
    if(!a.customGarment)inner=block('Outfit',choices('outfit',outfitNames(a),a.outfit),true);
    inner+=block('Body fit',range('shoulders','Shoulder width',a.shoulders)+partExport('body'));
    if((!mmd&&!openBase(a))||!a.customGarment)inner+=block(mmd?'Dress fabric':openBase(a)?'Top fabric':'Shirt fabric',choices('fabric',fabrics,a.fabric))+
      block('Colors',color('shirtColor',mmd?'Dress':openBase(a)?'Top':'Shirt',a)+(!a.customGarment&&(openBase(a)||a.outfit==='jacket')?color('jacketColor',mmd?'Overlays':openBase(a)?'Lower garment':'Jacket',a):''));
    inner+=block('Garment library',library('garment',project,a)+'<p class="hint">Import a skinned garment fitted to this character rig. A GLB avatar export supplies the authoring skeleton.</p>');
    }
  } else if(section==='accessory'){
    inner=block('Head attachment',library('accessory',project,a),true);
    if(a.accessory)inner+=block('Fit',range('accessoryX','Horizontal offset',a.accessoryX,{min:-1,max:1,step:.001,unit:'mm'})+
      range('accessoryY','Vertical offset',a.accessoryY,{min:-1,max:1,step:.001,unit:'mm'})+
      range('accessoryZ','Depth offset',a.accessoryZ,{min:-1,max:1,step:.001,unit:'mm'})+
      range('accessoryScale','Scale',a.accessoryScale,{min:.05,max:6,step:.01,unit:'scale'}));
    inner+='<p class="hint">Rigid parts attach at the temple. Placement is saved per character.</p>';
  } else if(section==='pose'){
    inner=(standard?block('Pose','<p class="hint">The imported source pose is retained.</p>',true):block('Body pose','<select id="pose" aria-label="Body pose" class="wide-select">'+options(poses,preview.pose)+'</select>',true))+
      block('Expression blendshapes',range('blink','Blink',preview.blink,{kind:'expression'})+range('happy',standard?.eyelids?.includes('happy')||standard?.expressions?.happy==='EyeCloseHappy'?'Smiling eyes':'Smile',preview.happy,{kind:'expression'})+range('aa','Mouth opening',preview.aa,{kind:'expression'}))+
      '<div class="stack-buttons"><button class="secondary" id="reset-preview">Reset preview</button></div>';
  } else {
    const locks=hiyori ? {palette:'Hair color'} : imported ? {body:'Body proportions'} :
      {body:'Body proportions',face:'Face identity',hair:'Hair shape',wardrobe:'Wardrobe',palette:'Color palette'};
    inner=block('Seed','<div class="seed-row"><input aria-label="Variation seed" id="seed" type="number" min="0" max="4294967295" step="1" value="'+character.seed+'"><button class="secondary" id="apply-seed">Apply</button></div>',true)+
      block('Keep fixed',Object.entries(locks).map(([key,label])=>'<label class="lock-row"><span>'+label+'</span><input type="checkbox" data-lock="'+key+'" '+(character.locks[key]?'checked':'')+'></label>').join(''))+
      '<div class="stack-buttons"><button class="primary" id="new-variation">'+icon('dice')+'Add variation to cast</button><button class="secondary" id="reroll">Reroll current character</button></div><p class="hint">A seed repeats the unlocked traits. A new variation keeps the original character in your cast.</p>';
  }
  return '<h1 class="panel-title">'+esc(sections[section])+'</h1>'+inner;
}


