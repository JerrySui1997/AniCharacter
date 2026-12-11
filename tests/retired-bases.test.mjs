import assert from 'node:assert/strict';
import test from 'node:test';
import {makeProject,parseProject} from '../src/project.mjs';
import {withoutRetiredStarters} from '../src/retired-bases.mjs';

test('restoring a cast removes stock samples and retains edited characters, library parts and active selection',()=>{
  const stock=parseProject(makeProject());
  const empty=withoutRetiredStarters(stock);
  assert.equal(empty.characters.length,0);
  assert.equal(empty.parts,stock.parts);
  const edited=structuredClone(stock);
  edited.characters[1].appearance.fringe=.17;
  const kept=withoutRetiredStarters(edited);
  assert.deepEqual(kept.characters,[edited.characters[1]]);
  assert.equal(kept.activeId,'ren');
  assert.equal(withoutRetiredStarters(kept),kept);
  const groza=parseProject(makeProject('groza-v1'));
  assert.equal(withoutRetiredStarters(groza),groza);
  const additional=structuredClone(stock.characters[0]);
  additional.id='character-99c7dbe1-0edb-4124-aa80-2151abef1071';additional.name='Mira 2';
  assert.equal(withoutRetiredStarters({...stock,characters:[additional]}).characters.length,0);
  additional.appearance.eyeSize=.23;
  assert.equal(withoutRetiredStarters({...stock,characters:[additional]}).characters.length,1);
});
