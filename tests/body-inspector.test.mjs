import test from 'node:test';
import assert from 'node:assert/strict';
import { BODY_DEFAULTS, BODY_GROUPS, FIT_POINTS } from '../src/body/traits.mjs';
import { inspector, sections } from '../src/inspector.mjs';

const project = { parts: [] };
const character = { appearance: { base: 'studio', shoulders: .67 }, locks: {}, seed: 31 };
const imported = { ...character, appearance: { base: 'imported', characterModel: 'asset', fitUp: 'Z', fitFront: '-Y' } };
const panel = (section, who, ui) => inspector(section, project, who, {}, false, ui);

test('the Body panel uses the shared proportions and supports older character settings', () => {
  const html = panel('body', character);
  const keys = [...html.matchAll(/data-trait="([^"]+)"/g)].map(match => match[1]);
  assert.equal(sections.body, 'Body');
  assert.deepEqual(keys, Object.values(BODY_GROUPS).flatMap(group => Object.keys(group)));
  assert.equal(keys.length, Object.keys(BODY_DEFAULTS).length);
  assert.match(html, /data-trait="shoulders"[^>]*value="0\.67"/);
  assert.match(html, /data-trait="height"[^>]*value="0\.5"/);
  assert.match(html, /id="reset-body"/);
  assert.match(html, /id="body-preset"/);
  assert.doesNotMatch(html, /id="toggle-fit"/);
});

test('a whole character opens body tools for a previously selected starter section', () => {
  const body = panel('body', imported);
  for (const section of ['face', 'hair', 'wardrobe', 'accessory', 'pose']) {
    assert.equal(panel(section, imported), body);
  }
  assert.match(body, /id="toggle-fit"/);
  assert.doesNotMatch(body, /data-choice=|data-mount=|data-expression=/);
  assert.deepEqual([...panel('variation', imported).matchAll(/data-lock="([^"]+)"/g)].map(m => m[1]), ['body']);
  assert.match(panel('variation', character), /data-lock="face"/);
});

test('opening an archived character exposes its head editor without offering retired bases', () => {
  const starter = { ...character, appearance: { base: 'open-v1', customHead: 'part-1' } };
  const packs = new Map([['open-v1', { label: 'Eden' }], ['amarillo-v1', { label: 'Amarillo' }]]);
  const face=inspector('face', project, starter, {}, packs);
  assert.doesNotMatch(face, /id="base"|Eden|Amarillo|Studio base/);
  assert.match(face, /data-mount="customHead"/);
});

test('manual fit controls expose the axes, selected anatomical joint and its editable coordinates', () => {
  const html = panel('body', imported, {
    fitting: true, fitMode: '12 of 14 landmarks mapped from bones', selectedPoint: 'leftLowerArm',
    landmarks: { leftLowerArm: [.481, 1.21, -.114] },
  });
  assert.match(html, /12 of 14 landmarks mapped from bones/);
  const choices = id => html.split('id="' + id + '">')[1].split('</select>')[0];
  assert.match(choices('fit-up'), /value="Z" selected/);
  assert.match(choices('fit-front'), /value="-Y" selected/);
  assert.doesNotMatch(html, /data-trait=|id="body-preset"|id="reset-body"/);
  assert.match(html, /<option value="leftLowerArm" selected>Left elbow<\/option>/);
  assert.match(html, /data-fit-axis="0" value="0\.481"/);
  assert.match(html, /data-fit-axis="1" value="1\.21"/);
  assert.match(html, /data-fit-axis="2" value="-0\.114"/);
  assert.match(html, /id="reset-fit"/);
  for (const key of Object.keys(FIT_POINTS)) assert.ok(html.includes('<option value="' + key + '"'));
});
