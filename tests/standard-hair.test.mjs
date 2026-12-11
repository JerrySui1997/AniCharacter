import assert from 'node:assert/strict';
import test from 'node:test';
import { BufferGeometry, Group, Mesh } from 'three';
import { configureHairForEditor, createStandardHair, writeHairMaterial, writeHairDefault } from '../src/standard-hair.mjs';

test('two characters can wear different hair and export the selected materials as the glTF default', () => {
  const hair = { styles: ['First', 'Second'], selected: 'First', hiddenMaterial: 2 };
  const json = { asset: { extras: { aniStandard: {version:1, hair} } }, materials: [{},{},{}],
    meshes: [{primitives: hair.styles.map((style,i)=>({material: i ? 2 : 0, extras:{aniHair:{style, material:i}}}))}] };
  const primitives = json.meshes[0].primitives;
  configureHairForEditor(json);
  assert.deepEqual(primitives.map(p=>p.material), [0,1]);
  const group = new Group();
  for (const p of primitives) {
    const geometry = new BufferGeometry();
    geometry.userData.aniHair = p.extras.aniHair;
    group.add(new Mesh(geometry));
  }
  const duplicate = group.clone();
  const first = createStandardHair(group, json.asset, null);
  const second = createStandardHair(duplicate, json.asset, 'Second');
  assert.deepEqual(group.children.map(o=>o.visible),[true,false]);
  assert.deepEqual(duplicate.children.map(o=>o.visible),[false,true]);
  for (const primitive of primitives) writeHairMaterial(primitive,second);
  writeHairDefault(json,second);
  assert.deepEqual(primitives.map(p=>p.material),[2,1]);
  assert.equal(hair.selected,'Second');
  assert.equal(first.selected,'First');
});

test('unrelated GLBs keep their original materials', () => {
  const json={asset:{version:'2.0'},meshes:[{primitives:[{material:3}]}]};
  configureHairForEditor(json);
  assert.equal(json.meshes[0].primitives[0].material,3);
  assert.equal(createStandardHair(new Group(), json.asset),null);
});
