import test from 'node:test';
import assert from 'node:assert/strict';
import { BufferGeometry, Group, Mesh, MeshBasicMaterial } from 'three';
import { applyStandardExpressions, applyStandardIdentity, normalizeIdentityWeights, selectIdentity,
  setIdentityWeight, standardIdentityInfo } from '../src/standard-identity.mjs';

test('identity edits keep the amount requested and proportionally reduce the other donors', () => {
  const names = ['Kestern', 'Mishu', 'Eri'];
  assert.deepEqual(setIdentityWeight({Mishu:.6,Eri:.2}, 'Eri', .8, names), {Mishu:.2,Eri:.8});
  assert.deepEqual(selectIdentity('Mishu', names), {Mishu:1,Eri:0});
  assert.deepEqual(selectIdentity('Kestern', names), {Mishu:0,Eri:0});
});

test('identity state validates the convex blend', () => {
  assert.deepEqual(normalizeIdentityWeights({Mishu:.25,Eri:.75}, ['Kestern','Mishu','Eri']), {Mishu:.25,Eri:.75});
  assert.throws(() => normalizeIdentityWeights({Mishu:1,Eri:1}), /sum/i);
});

function sample() {
  const root = new Group();
  const spec = {version:1,base:'Kestern',identities:['Kestern','Cyber Girl','Eri'],
    expressions:{blink:'Close',aa:'A',happy:'SmileEyes'},
    correctives:{Eri:{blink:'Fit/Eri/blink',happy:'Fit/Eri/happy',aa:'Fit/Eri/aa'}},
    expressionGroups:{eyelids:['blink','happy']}};
  root.userData.sourceAsset = {extras:{aniStandard:spec}};
  const mesh = new Mesh(new BufferGeometry(),new MeshBasicMaterial());
  mesh.userData.sourceTargetNames = ['Close','A','SmileEyes','Identity/Cyber Girl','Identity/Eri',
    'Fit/Eri/blink','Fit/Eri/happy','Fit/Eri/aa'];
  mesh.morphTargetInfluences = [0,0,0,.35,.25,0,0,0];
  mesh.morphTargetDictionary = {IdentityCyberGirl:3,IdentityEri:4};
  root.add(mesh);
  return {root,mesh,info:standardIdentityInfo(root)};
}

test('original glTF target names drive the face independently of preview controls', () => {
  const {root,mesh,info} = sample();
  assert.deepEqual(info.initial, {'Cyber Girl':.35,Eri:.25});
  applyStandardIdentity(root, {'Cyber Girl':.4,Eri:.6}, info.names);
  applyStandardExpressions(root, {blink:.7,aa:.3,happy:.2}, info.expressions);
  assert.deepEqual(mesh.morphTargetInfluences, [.7,.3,.2,.4,.6,0,0,0]);
});

test('posed eyelids and lips follow the identity field, including at zero and simultaneous full blink and smile', () => {
  const {root,mesh,info} = sample();
  applyStandardIdentity(root, {Eri:.5}, info.names);
  applyStandardExpressions(root, {blink:.5,happy:.8,aa:.4}, info.expressions,info.correctives,info.eyelids);
  assert.deepEqual(mesh.morphTargetInfluences, [.5,.4,.4,0,.5,.25,.2,.2]);
  applyStandardExpressions(root, {blink:1,happy:1}, info.expressions,info.correctives,info.eyelids);
  assert.deepEqual(mesh.morphTargetInfluences, [1,0,0,0,.5,.5,0,0]);
  applyStandardExpressions(root, {}, info.expressions,info.correctives,info.eyelids);
  assert.deepEqual(mesh.morphTargetInfluences, [0,0,0,0,.5,0,0,0]);
});
