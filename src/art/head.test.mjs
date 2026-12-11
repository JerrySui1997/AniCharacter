import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildHead, identityWeights } from './head.mjs';
import { buildHair } from './hair.mjs';

test('all painted eye layers close on the same curved lid across identity extremes', () => {
  for (const value of [0,1]) {
    const p={head:value?'angular':'round',eyeSize:value,jaw:value,pupilSize:value,browTilt:value};
    const group=buildHead(p);
    const weights={...identityWeights(p),blink:1,happy:.75,aa:0};
    const surfaces=group.children.filter(mesh=>['Eye white','Iris','Pupil','Highlight','Iris gleam'].includes(mesh.name));
    assert.equal(surfaces.length,10);
    for (const mesh of surfaces) {
      const position=mesh.geometry.attributes.position;
      let x, min, max;
      for (let i=0;i<position.count;i++) {
        const px=position.getX(i);
        if(i===0||Math.abs(px-x)>1e-8){x=px;min=Infinity;max=-Infinity;}
        let y=position.getY(i);
        for(const [key,amount] of Object.entries(weights)){
          const target=mesh.geometry.morphAttributes.position[mesh.morphTargetDictionary[key]];
          y+=target.getY(i)*amount;
        }
        min=Math.min(min,y);max=Math.max(max,y);
        assert.ok(max-min<1e-6,mesh.name+' has a gap at full blink');
      }
    }
  }
});
test('three hairstyles cover the crown and have distinct resting silhouettes',()=>{
  const minima=['sweep','bob','crop'].map(hair=>{
    const group=buildHair({hair});
    const cap=group.getObjectByName('Fitted scalp cap');
    assert.ok(cap?.isMesh);
    const bounds=new THREE.Box3().setFromObject(group);
    assert.ok(bounds.max.y>.315);
    return bounds.min.y;
  });
  assert.ok(minima[0]<minima[1]&&minima[1]<minima[2]);
});
