import test from 'node:test';
import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { makeProject } from '../src/project.mjs';
import { assembleAvatar } from '../src/avatar.mjs';

test('changing proportions keeps the skeleton, shirt and jacket on the same body', () => {
  for (const shoulders of [0, 1]) {
    const props = { ...makeProject().characters[0].appearance, shoulders };
    const avatar = assembleAvatar(props);
    const sleeve = avatar.root.getObjectByName('left continuous sleeve');
    assert.ok(sleeve?.isSkinnedMesh);
    assert.equal(sleeve.skeleton, avatar.skeleton);
    const hand = avatar.bones.leftHand;
    const rest = hand.getWorldPosition(new Vector3());
    avatar.preview('raised', {blink: 1, happy: .7, aa: 0});
    assert.ok(hand.getWorldPosition(new Vector3()).y > rest.y + .20);
    const mouth = avatar.root.getObjectByName('Mouth');
    assert.equal(mouth.morphTargetInfluences[mouth.morphTargetDictionary.happy], .7);
    avatar.preview('rest', {});
    assert.ok(hand.getWorldPosition(new Vector3()).distanceTo(rest) < 1e-5);
    avatar.dispose();
  }
});

test('two recipes share facial topology and retain different independent identity weights during a blink', () => {
  const [first, second] = makeProject().characters.map(c => assembleAvatar(c.appearance));
  const a = first.root.getObjectByName('Face');
  const b = second.root.getObjectByName('Face');
  assert.deepEqual(a.geometry.index.array, b.geometry.index.array);
  const jaw = a.morphTargetDictionary.jawTaper;
  assert.notEqual(a.morphTargetInfluences[jaw], b.morphTargetInfluences[jaw]);
  const original = a.morphTargetInfluences[jaw];
  first.preview('lean', {blink: 1, happy: .75});
  assert.equal(a.morphTargetInfluences[jaw], original);
  assert.equal(b.morphTargetInfluences[b.morphTargetDictionary.blink], 0);
  first.dispose(); second.dispose();
});
