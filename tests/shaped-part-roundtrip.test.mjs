import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { assembleAvatar } from '../src/avatar.mjs';
import { rigDefinition } from '../src/art/rig.mjs';
import { BODY_DEFAULTS } from '../src/body/traits.mjs';
import { defaultAppearance } from '../src/project.mjs';
import { exportCharacterPart } from '../src/io/part-export.mjs';
import { loadPart } from '../src/io/parts.mjs';

globalThis.FileReader ??= class {
  async readAsArrayBuffer(blob) { this.result = await blob.arrayBuffer(); this.onloadend(); }
};
const vector = (x = 0, y = 0, z = 0) => new THREE.Vector3(x,y,z);
const material = name => Object.assign(new THREE.MeshStandardMaterial({color:'#b27b81'}), {name});

function wardrobe() {
  const root = new THREE.Group(), definition = rigDefinition(), bones = new Map();
  for (const joint of definition) {
    const b = new THREE.Bone(), parent = bones.get(joint.parent);
    b.name = joint.name;
    b.position.fromArray(joint.position);
    if (parent) b.position.sub(vector().fromArray(definition.find(node => node.name === joint.parent).position));
    (parent || root).add(b); bones.set(b.name,b);
  }
  const selected = ['hips','spine','chest','leftUpperArm','leftLowerArm','leftHand'];
  const positions = [-.13,1.17,.081, .15,1.27,.075, -.12,.99,.08, .15,.90,.085, .31,1.35,.047, .43,1.28,.043, .65,1.34,.038];
  const geometry = new THREE.BufferGeometry().setIndex([0,1,2,1,3,2,1,4,5,4,6,5]);
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geometry.setAttribute('skinIndex',new THREE.Uint16BufferAttribute([2,1,0,0, 2,3,0,0, 1,0,0,0, 0,1,0,0, 3,4,0,0, 4,3,0,0, 5,4,0,0],4));
  geometry.setAttribute('skinWeight',new THREE.Float32BufferAttribute([.8,.2,0,0, .8,.2,0,0, .8,.2,0,0, .8,.2,0,0, .9,.1,0,0, .8,.2,0,0, .8,.2,0,0],4));
  geometry.computeVertexNormals();
  const mesh = new THREE.SkinnedMesh(geometry,material('ArtistSilk')); mesh.name = 'WardrobeFitProbe';
  root.add(mesh); root.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(selected.map(name=>bones.get(name))));
  root.userData.fullOutfit = true;
  return root;
}

function rigid(name, offset, scale, morph = false) {
  const geometry = new THREE.BoxGeometry(...scale).translate(...offset);
  if (morph) {
    const delta = new Float32Array(geometry.attributes.position.count*3);
    for (let i = 0; i < delta.length; i+=3) delta[i+1] = i % 6 === 0 ? -.016 : .004;
    geometry.morphTargetsRelative = true;
    const blink = new THREE.Float32BufferAttribute(delta,3); blink.name = 'blink';
    geometry.morphAttributes.position = [blink];
  }
  const mesh = new THREE.Mesh(geometry,material(name+'Material')); mesh.name = name;
  return new THREE.Group().add(mesh);
}

function character() {
  const appearance = {...defaultAppearance(), shoulders:.83, height:.78, build:.84, headSize:.78, neckLength:.66,
    torsoLength:.62, chestWidth:.77, waistDepth:.66, upperArmLength:.88, lowerArmLength:.73, hipWidth:.72,
    accessoryX:.026, accessoryY:-.018, accessoryZ:.013, accessoryScale:1.41,
    customHead:'head', customHair:'hair', accessory:'accessory', customGarment:'garment'};
  const library = new Map([
    ['garment',wardrobe()], ['head',rigid('HeadFitProbe',[0,.14,0],[.23,.26,.18],true)],
    ['hair',rigid('HairFitProbe',[.085,.14,-.08],[.065,.33,.06])],
    ['accessory',rigid('PinFitProbe',[.014,.002,.004],[.043,.021,.017])],
  ]);
  return {appearance,library,source:assembleAvatar(appearance,library)};
}

function points(mesh, offset = vector()) {
  return Array.from({length:mesh.geometry.attributes.position.count}, (_,i) =>
    mesh.getVertexPosition(i,vector()).applyMatrix4(mesh.matrixWorld).add(offset));
}
function assertSame(actual,expected,label) {
  assert.equal(actual.length,expected.length);
  const error = Math.max(...actual.map((p,i)=>p.distanceTo(expected[i])));
  assert.ok(error < 4e-6, `${label} deviates by ${error} m`);
}

test('a garment GLB shows the edited body on its own and mounts exactly once after reimport', async () => {
  const {source,appearance,library} = character();
  const sourceMesh = source.root.getObjectByName('WardrobeFitProbe');
  const shaped = points(sourceMesh);
  source.setBody(BODY_DEFAULTS);
  assert.ok(points(sourceMesh).some((p,i)=>p.distanceTo(shaped[i]) > .06));
  source.setBody(appearance);
  const bytes = await exportCharacterPart(source,'garment',{name:'Edited wardrobe'});
  const standalone = (await new GLTFLoader().parseAsync(bytes,'')).scene;
  standalone.updateMatrixWorld(true);
  assertSame(points(standalone.getObjectByName('WardrobeFitProbe')),shaped,'standalone shaped GLB');
  const part = await loadPart(bytes,'garment');
  assert.equal(part.userData.fullOutfit,true);
  const edited = assembleAvatar({...appearance,customGarment:'new garment'},new Map(library).set('new garment',part));
  const mounted = edited.root.getObjectByName('WardrobeFitProbe');
  assert.equal(mounted.material.name,'ArtistSilk');
  assertSame(points(mounted),shaped,'remounted garment');
  for (const body of [BODY_DEFAULTS,{...appearance,build:.22,upperArmLength:.27,headSize:.34}]) {
    source.setBody(body); edited.setBody(body);
    source.preview('raised'); edited.preview('raised');
    assertSame(points(mounted),points(sourceMesh),'garment after further edits and posing');
  }
  const differentShoulders = {...appearance,shoulders:.16};
  const originalFit = assembleAvatar(differentShoulders,library);
  const reimportedFit = assembleAvatar({...differentShoulders,customGarment:'new garment'},new Map(library).set('new garment',part));
  assertSame(points(reimportedFit.root.getObjectByName('WardrobeFitProbe')),points(originalFit.root.getObjectByName('WardrobeFitProbe')),'native shoulder rebind');
  originalFit.dispose(); reimportedFit.dispose();
  source.dispose(); edited.dispose();
});

for (const [slot,name,field] of [['head','HeadFitProbe','customHead'],['hair','HairFitProbe','customHair'],['accessory','PinFitProbe','accessory']]) {
  test(`the shaped ${slot} retains its stand-alone size, pivot and source fitting on remount`, async () => {
    const {source,appearance,library} = character();
    const before = source.root.getObjectByName(name), pivot = slot === 'accessory' ? vector().fromArray(source.templePivot) : source.bones.head.getWorldPosition(vector());
    const shaped = points(before), bytes = await exportCharacterPart(source,slot,{templePivot:source.templePivot});
    const standalone = (await new GLTFLoader().parseAsync(bytes,'')).scene;
    standalone.updateMatrixWorld(true);
    assertSame(points(standalone.getObjectByName(name),pivot),shaped,'standalone '+slot);
    const loaded = await loadPart(bytes,slot), id = 'reimported '+slot;
    const target = assembleAvatar({...appearance,[field]:id}, new Map(library).set(id,loaded));
    const after = target.root.getObjectByName(name);
    assert.equal(after.material.name,name+'Material');
    assertSame(points(after),shaped,'remounted '+slot);
    source.setBody(BODY_DEFAULTS); target.setBody(BODY_DEFAULTS);
    source.preview('lean',{blink:.73}); target.preview('lean',{blink:.73});
    assertSame(points(after),points(before),slot+' after editing and posing');
    if (slot === 'head') assert.equal(after.morphTargetInfluences[after.morphTargetDictionary.blink],.73);
    source.dispose(); target.dispose();
  });
}

test('Groza replaces its stockings exactly once for a full exported outfit and keeps them with a partial garment', async () => {
  const scene = wardrobe(), dress = scene.getObjectByName('WardrobeFitProbe');
  dress.name = 'Dress';
  const stockings = dress.clone(); stockings.name = 'Stockings'; scene.add(stockings);
  const templates = new Map([['groza-v1',{scene}]]);
  const p = {...defaultAppearance(),base:'groza-v1',build:.82,upperArmLength:.68};
  const source = assembleAvatar(p,new Map(),templates);
  const data = await exportCharacterPart(source,'garment');
  const full = await loadPart(data,'garment');
  const target = assembleAvatar({...p,customGarment:'full'},new Map([['full',full]]),templates);
  const visibleStockings = [];
  target.root.traverseVisible(node=>{ if (node.isMesh && node.name==='Stockings') visibleStockings.push(node); });
  assert.equal(visibleStockings.length,1);
  assertSame(points(visibleStockings[0]),points(source.root.getObjectByName('Stockings')),'Groza stockings');
  const partial = wardrobe(); partial.userData.fullOutfit = false;
  const partialTarget = assembleAvatar({...p,customGarment:'partial'},new Map([['partial',partial]]),templates);
  assert.equal(partialTarget.root.getObjectByName('Stockings').visible,true);
  source.dispose(); target.dispose(); partialTarget.dispose();
});

test('neutral geometry uses the legacy garment layout and an accessory mount remains independently reversible', async () => {
  const {source,appearance,library} = character();
  source.setBody(BODY_DEFAULTS);
  const neutral = await exportCharacterPart(source,'garment');
  const decoded = await new GLTFLoader().parseAsync(neutral,'');
  assert.equal(decoded.parser.json.asset.extras.anicharacterPart.fit,undefined);
  assert.ok(decoded.parser.json.meshes.every(mesh=>mesh.primitives.every(p=>!Object.keys(p.attributes).some(k=>k.includes('ANICHAR_REST')))));
  const previous = points(source.root.getObjectByName('PinFitProbe'));
  const bytes = await exportCharacterPart(source,'accessory',{templePivot:source.templePivot});
  const remount = assembleAvatar({...appearance,...BODY_DEFAULTS,accessory:'pin'},new Map(library).set('pin',await loadPart(bytes,'accessory')));
  assertSame(points(remount.root.getObjectByName('PinFitProbe')),previous,'independent accessory fitting');
  source.dispose(); remount.dispose();
});
