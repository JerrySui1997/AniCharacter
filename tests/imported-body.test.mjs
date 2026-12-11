import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { Box3, Matrix4, Vector3 } from 'three';
import { deflateSync } from 'three/addons/libs/fflate.module.js';
import { readGlb, GlbWriter } from '../src/import/glb.mjs';
import { loadCharacter } from '../src/import/character.mjs';
import { createImportedAvatar, humanoidBones, inferFitAxes } from '../src/imported-avatar.mjs';
import { exportImportedCharacter } from '../src/io/character-export.mjs';
import { assembleAvatar } from '../src/avatar.mjs';
import { defaultAppearance } from '../src/project.mjs';
import { digestBytes } from '../src/recipe.mjs';

function fixture(skinned) {
  const json = {asset:{version:'2.0',copyright:'Fixture artist'},scene:0,scenes:[{nodes:[0]}],
    nodes:[{name:'Centimeter source',translation:[30,7,-4],children:[1,2]}],
    meshes:[],materials:[{name:'Original fabric'}],accessors:[], extras:{artist:'Keep this metadata'}};
  const writer = new GlbWriter(json);
  function accessor(values, type, options={}, integer=false) {
    const array = integer ? Uint16Array.from(values) : Float32Array.from(values);
    const components = {VEC3:3,VEC4:4,SCALAR:1,MAT4:16}[type];
    return json.accessors.push({bufferView:writer.view(array),componentType:integer?5123:5126,count:array.length/components,type,...options})-1;
  }
  const position=accessor([-8,0,0, 8,0,0, 6,75,2, -6,75,2, 8,150,0, -8,150,0],'VEC3',{min:[-8,0,0],max:[8,150,2]});
  const delta=accessor([0,0,0, 0,0,0, 0,0,1, 0,0,1, 0,0,0, 0,0,0],'VEC3',{min:[0,0,0],max:[0,0,1]});
  const prim={attributes:{POSITION:position},material:0,targets:[{POSITION:delta}]};
  json.meshes.push({name:'Authored mesh',primitives:[prim],weights:[0],extras:{targetNames:['Smile']}});
  if(skinned){
    const hips=accessor(Array(24).fill(0).map((_,i)=>i===16||i===20?1:0),'VEC4',{},true);
    const weights=accessor(Array.from({length:24},(_,i)=>+(i%4===0)),'VEC4');
    Object.assign(prim.attributes,{JOINTS_0:hips,WEIGHTS_0:weights});
    json.nodes.push({name:'Artist root',translation:[0,68,0],children:[3]}, {name:'Body',mesh:0,skin:0}, {name:'Artist head',translation:[0,65,0]});
    // Vertices and the skeleton both inherit the translated parent.
    const binds=[new Matrix4().makeTranslation(0,-68,0),new Matrix4().makeTranslation(0,-133,0)];
    json.skins=[{joints:[1,3],inverseBindMatrices:accessor(binds.flatMap(m=>m.toArray()),'MAT4')}];
    json.extensionsUsed=['VRMC_vrm'];
    json.extensions={VRMC_vrm:{specVersion:'1.0',meta:{name:'Original',authors:['Fixture artist']},
      humanoid:{humanBones:{hips:{node:1},head:{node:3}}}}};
    json.animations=[{name:'Bob',samplers:[{input:accessor([0,1],'SCALAR',{min:[0],max:[1]}),
      output:accessor([0,65,0, 0,70,0],'VEC3')}],channels:[{sampler:0,target:{node:3,path:'translation'}}]}];
  }else{
    json.nodes.push({name:'Left fabric',translation:[18,0,0],mesh:0},{name:'Right fabric',translation:[-18,0,0],mesh:0});
  }
  return writer.finish();
}
function sample(root) {
  root.updateMatrixWorld(true);
  const points=[];
  root.traverse(mesh=>{
    if(!mesh.isMesh)return;
    for(let i=0;i<mesh.geometry.attributes.position.count;i++){
      points.push(mesh.localToWorld(mesh.getVertexPosition(i,new Vector3())));
    }
  });
  return points;
}
test('a shallow source-Y axis is recognized on an upright Z-up character with no rig',async()=>{
  const template=await loadCharacter(fixture(false));
  template.rotation.x=Math.PI/2;
  assert.deepEqual(inferFitAxes(template),{fitUp:'Z',fitFront:'-Y'});
});

test('Blender side suffixes still identify authored joints after the loader sanitizes display names',async()=>{
  const {json,binary}=readGlb(fixture(true)),writer=new GlbWriter(json);
  writer.append(binary);
  delete json.extensions;delete json.extensionsUsed;
  json.nodes[1].name='Pelvis';json.nodes[3].name='Head';
  for(const [name,x] of [['DEF-upper_arm.L',10],['DEF-upper_arm.R',-10],['DEF-forearm.L',24]]) {
    const id=json.nodes.push({name,translation:[x,42,0]})-1;
    json.nodes[1].children.push(id);json.skins[0].joints.push(id);
  }
  delete json.skins[0].inverseBindMatrices;
  const bones=humanoidBones(await loadCharacter(writer.finish()));
  assert.equal(bones.leftUpperArm?.userData.name,'DEF-upper_arm.L');
  assert.equal(bones.rightUpperArm?.userData.name,'DEF-upper_arm.R');
  assert.equal(bones.leftLowerArm?.userData.name,'DEF-forearm.L');
});

test('editing a visible mesh preserves its original geometry for other scene nodes that instance it',async()=>{
  const {json,binary}=readGlb(fixture(false)),writer=new GlbWriter(json);
  writer.append(binary);
  const untouched=structuredClone(json.meshes[0]);
  const alternate=json.nodes.push({name:'Alternate outfit',mesh:0})-1;
  json.scenes.push({nodes:[alternate]});
  const source=writer.finish(),template=await loadCharacter(source);
  const avatar=assembleAvatar({...defaultAppearance(),base:'imported',characterModel:'model',height:.8},new Map([['model',template]]));
  const output=readGlb(exportImportedCharacter(source,avatar,template)).json;
  assert.deepEqual(output.meshes[output.nodes[alternate].mesh],untouched);
  assert.notEqual(output.nodes[1].mesh,output.nodes[alternate].mesh);
  avatar.dispose();
});
for(const skinned of [false,true]) {
  test(`whole ${skinned?'skinned VRM':'static instanced GLB'} edits survive source-space export and reload`,async()=>{
    const original=fixture(skinned),template=await loadCharacter(original);
    const settings={...defaultAppearance(),base:'imported',characterModel:'model',...inferFitAxes(template)};
    const reference=sample(template);
    const shaped=assembleAvatar({...settings,height:.83,build:.71},new Map([['model',template]]));
    const geometry=sample(shaped.root);
    const viewToSource=shaped.model.parent.matrixWorld.clone().invert();
    const expected=geometry.map(p=>p.applyMatrix4(viewToSource));
    const originalHeight=new Box3().setFromPoints(reference).getSize(new Vector3()).y;
    assert.ok(new Box3().setFromPoints(expected).getSize(new Vector3()).y > originalHeight*1.05);
    const exported=exportImportedCharacter(original,shaped,template);
    const file=readGlb(exported).json,source=readGlb(original).json;
    assert.deepEqual(file.materials,source.materials);
    assert.deepEqual(file.extensions,source.extensions);
    assert.deepEqual(file.extras,source.extras);
    assert.equal(file.asset.copyright,'Fixture artist');
    const decoded=await loadCharacter(exported);
    const actual=sample(decoded);
    assert.equal(actual.length,expected.length);
    for(let i=0;i<actual.length;i++)assert.ok(actual[i].distanceTo(expected[i])<.002,`vertex ${i}: ${actual[i].toArray()} vs ${expected[i].toArray()}`);
    if(skinned) {
      const channel=file.animations[0].channels[0],keys=decoded.animationTranslations.get(file.animations[0].samplers[channel.sampler].output);
      assert.ok(Math.abs(keys.getY(0)-file.nodes[3].translation[1])<1e-4);
      assert.ok(Math.abs(keys.getY(1)-keys.getY(0)-5)<1e-4);
      assert.equal(decoded.getObjectByName('Body').morphTargetDictionary.Smile,0);
    }else assert.notEqual(file.nodes[1].mesh,file.nodes[2].mesh);
    const neutral=createImportedAvatar(settings,template);
    shaped.setBody(settings);
    const reset=sample(shaped.root);
    for(const [i,p] of sample(neutral.root).entries())assert.ok(p.distanceTo(reset[i])<1e-5);
    assert.deepEqual(sample(template),reference);
    shaped.dispose();neutral.dispose();
  });
}

test('a topology-matched physique profile replaces radial Build and bakes once on export', async () => {
  const { json, binary } = readGlb(fixture(true));
  json.asset.extras = { aniBody: { physique: { id: 'test-body' } } };
  const writer = new GlbWriter(json);
  writer.append(binary.subarray(0, json.buffers[0].byteLength));
  const source = writer.finish();
  const compress = values => Buffer.from(deflateSync(values)).toString('base64');
  const encode = z => {
    const values = new Int16Array(18);
    values[2 * 3 + 2] = z;
    return compress(new Uint8Array(values.buffer));
  };
  const profile = {
    sha256: await digestBytes(source), node: 2, primitive: 0, count: 6,
    targets: { lean: encode(-8000), fuller: encode(12000), soft: encode(0), athletic: encode(0) },
    fallback: compress(Uint8Array.of(0, 0, 0, 255, 0, 0)),
  };
  const options = { physiqueProfiles: { 'test-body': profile } };
  const template = await loadCharacter(source, options);
  const appearance = { ...defaultAppearance(), base: 'imported', characterModel: 'fixed' };
  const avatar = assembleAvatar(appearance, new Map([['fixed', template]]));
  const generic = assembleAvatar({ ...appearance, build: .75 },
    new Map([['fixed', await loadCharacter(source, { physiqueProfiles: null })]]));
  const mesh = avatar.root.getObjectByName('Body');
  const z = () => mesh.geometry.attributes.position.getZ(2);
  try {
    assert.equal(z(), 2);
    avatar.setBody({ ...appearance, build: 0 });
    assert.ok(Math.abs(z() - 1.92) < 1e-5, `lean endpoint was ${z()}`);
    avatar.setBody({ ...appearance, build: .75 });
    assert.ok(Math.abs(z() - 2.06) < 1e-5, `halfway to the fuller endpoint was ${z()}`);
    const unmatched = mesh.geometry.attributes.position.getX(3);
    const genericWidth = generic.root.getObjectByName('Body').geometry.attributes.position.getX(3);
    assert.ok(Math.abs(genericWidth + 6) > .1, 'the anatomical field changes this vertex');
    assert.ok(Math.abs(unmatched - genericWidth) < 1e-5, `unmatched vertex reached ${unmatched} instead of ${genericWidth}`);
    const nativeShape = mesh.geometry.morphAttributes.position[0];
    assert.ok(Math.abs(nativeShape.getZ(2) - 1) < 1e-5, 'a source morph keeps its original relative travel');
    const exported = await loadCharacter(exportImportedCharacter(source, avatar, template), options);
    assert.ok(Math.abs(exported.getObjectByName('Body').geometry.attributes.position.getZ(2) - 2.06) < 1e-5);
    assert.equal(exported.bodyPhysique, null, 'the baked result has a different source digest');
    avatar.setBody(appearance);
    assert.equal(z(), 2);
  } finally {
    avatar.dispose();
    generic.dispose();
  }
});

test('shared mesh extras cannot redirect a physique profile to another node or primitive', async () => {
  const { json, binary } = readGlb(fixture(false));
  json.asset.extras = { aniBody: { physique: { id: 'instanced' } } };
  const mesh = json.meshes[0];
  mesh.extras.sourceNode = 2;
  mesh.primitives.push(structuredClone(mesh.primitives[0]));
  const writer = new GlbWriter(json);
  writer.append(binary.subarray(0, json.buffers[0].byteLength));
  const source = writer.finish();
  const vertex = new Int16Array(18);
  vertex[8] = 8000;
  const target = Buffer.from(deflateSync(new Uint8Array(vertex.buffer))).toString('base64');
  const options = { physiqueProfiles: { instanced: {
    sha256: await digestBytes(source), node: 2, primitive: 1, count: 6,
    targets: { lean: target, fuller: target, soft: target, athletic: target },
  } } };
  const template = await loadCharacter(source, options);
  const appearance = { ...defaultAppearance(), base: 'imported', characterModel: 'instanced', build: 1 };
  const avatar = assembleAvatar(appearance, new Map([['instanced', template]]));
  const control = assembleAvatar(appearance, new Map([['instanced', await loadCharacter(source)]]));
  function depths(model) {
    const result = [];
    model.traverse(object => {
      if (object.isMesh) result.push(Number(object.geometry.attributes.position.getZ(2).toFixed(4)));
    });
    return result;
  }
  try {
    assert.deepEqual(depths(avatar.model), [...depths(control.model).slice(0, 3), 2.08]);
  } finally {
    avatar.dispose();
    control.dispose();
  }
});

const fixedBody = new URL('../assets/local/standardized/Fixed%20body.glb', import.meta.url);
test('the Studio skin join stays closed and smooth through neck edits and GLB export', { skip: !existsSync(fixedBody) }, async () => {
  const { json, binary } = readGlb(readFileSync(fixedBody));
  json.materials = json.materials.map(({ name }) => ({ name }));
  const writer = new GlbWriter(json);
  writer.append(binary.subarray(0, json.buffers[0].byteLength));
  const source = writer.finish(), template = await loadCharacter(source);
  const appearance = { ...defaultAppearance(), base: 'imported', characterModel: 'fixed' };
  const avatar = assembleAvatar(appearance, new Map([['fixed', template]]));
  const meshes = root => {
    const result = {};
    root.traverse(mesh => {
      if (mesh.material?.name === 'Face') result.face = mesh;
      if (mesh.material?.name === 'Bare skin') result.body = mesh;
    });
    return result;
  };
  const { face, body } = meshes(avatar.root);
  const position = (mesh, i) => mesh.localToWorld(mesh.getVertexPosition(i, new Vector3()));
  const key = (mesh, i) => new Vector3().fromBufferAttribute(mesh.geometry.attributes.position, i).toArray().join(',');
  const headVertices = new Map(Array.from({ length: face.geometry.attributes.position.count }, (_, i) => [key(face, i), i]));
  const join = [];
  for (let i = 0; i < body.geometry.attributes.position.count; i++) {
    const head = headVertices.get(key(body, i));
    if (head !== undefined) join.push([head, i]);
  }
  assert.equal(new Set(join.map(([head]) => head)).size, 14, 'all points on the authored rim');
  assert.ok(join.length > 14, 'the check includes split UV vertices');
  const p = new Vector3(), q = new Vector3();
  function check(root, label) {
    const { face, body } = meshes(root);
    for (const [head, torso] of join) {
      const gap = position(face, head).distanceTo(position(body, torso));
      assert.ok(gap < 2e-6, `${label} opened the neck by ${(gap * 1000).toFixed(3)} mm`);
      p.fromBufferAttribute(face.geometry.attributes.normal, head);
      q.fromBufferAttribute(body.geometry.attributes.normal, torso);
      assert.ok(p.angleTo(q) < .01, `${label} created a hard shading edge at the neck`);
    }
  }
  try {
    const crown = position(face, 223);
    const chinOffset = position(face, 108).sub(crown);
    check(avatar.root, 'original');
    for (const neckLength of [0, 1]) {
      avatar.setBody({ ...appearance, neckLength });
      check(avatar.root, `neck length ${neckLength}`);
      const offset = position(face, 108).sub(position(face, 223));
      assert.ok(offset.distanceTo(chinOffset) < .00025, 'neck length preserves the chin relative to the crown');
    }
    assert.ok(position(face, 223).y - crown.y > .05, 'the long setting preserves the extension range');
    for (const controls of [{ neckWidth: 1 }, { headSize: 0 },
      { headSize: 1, neckWidth: 1, neckLength: 0, chestWidth: .7, torsoLength: .8 }]) {
      avatar.setBody({ ...appearance, ...controls });
      check(avatar.root, JSON.stringify(controls));
    }
    assert.ok(position(face, 223).distanceTo(crown) > .01, 'the head still responds to reshaping');
    const released = await loadCharacter(exportImportedCharacter(source, avatar, template));
    check(released, 'reimported GLB');
    avatar.setBody(appearance);
    check(avatar.root, 'reset');
    assert.ok(position(face, 223).distanceTo(crown) < 1e-7, 'reset restores the original head');
  } finally {
    avatar.dispose();
  }
});
