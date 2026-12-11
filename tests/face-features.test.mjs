import { landmarkModel, projectPoint, fitReferences, usableReference, matchError } from '../src/face/reference-fit.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { FACE_GROUPS, readFaceFeatures } from '../src/face/controls.mjs';
import { featureOffset } from '../src/face/field.mjs';
import { applySculptOffsets, photoFeatureBounds, solveSculptDrag } from '../src/face/sculpt.mjs';
import { GlbWriter, readGlb } from '../src/import/glb.mjs';
import { loadCharacter } from '../src/import/character.mjs';
import { assembleAvatar } from '../src/avatar.mjs';
import { exportImportedCharacter } from '../src/io/character-export.mjs';
import { defaultAppearance, makeProject, parseProject } from '../src/project.mjs';

test('feature values are independent, signed and optional in older casts', () => {
  const original = makeProject(), character = original.characters[0];
  delete character.appearance.faceFeatures;
  delete character.appearance.faceAsymmetry;
  assert.deepEqual(parseProject(original).characters[0].appearance.faceFeatures, {});
  assert.deepEqual(parseProject(original).characters[0].appearance.faceAsymmetry, {});
  character.appearance.faceFeatures = { jawWidth: -1, tipDepth: .8, eyeWidth: 1, irisSize: 0 };
  assert.deepEqual(parseProject(original).characters[0].appearance.faceFeatures, { jawWidth: -1, tipDepth: .8, eyeWidth: 1 });
  assert.throws(() => readFaceFeatures({ tipDepth: 1.1 }));
  assert.throws(() => readFaceFeatures({ eyeWidths: .5 }));
  character.appearance.faceAsymmetry={browHeight:.75};
  assert.deepEqual(parseProject(original).characters[0].appearance.faceAsymmetry,{browHeight:.75});
  character.appearance.faceAsymmetry={eyeWidth:.5};
  assert.throws(()=>parseProject(original),/side outside/);
});

test('all feature fields mirror about the midline and pin the neck', () => {
  const left = new Vector3(), right = new Vector3();
  const samples = [[23,22,-30], [55,28,-34], [42,63,-25], [6,16,-16], [5,1,-7],
    [12,-32,-18], [3,-28,-14], [3,-35,-17], [58,-16,-48], [44,-38,-44], [15,-54,-36]];
  for (const [group, controls] of Object.entries(FACE_GROUPS)) {
    for (const key of Object.keys(controls)) {
      let largest = 0;
      for (const [x,y,z] of samples) {
        for (const part of ['skin','lash','brow','iris','glint']) {
          featureOffset(key, group, part, x, y, z, right);
          featureOffset(key, group, part, -x, y, z, left);
          assert.ok(Math.abs(right.x + left.x) + Math.abs(right.y - left.y) + Math.abs(right.z - left.z) < 1e-10, key);
          largest = Math.max(largest, left.length());
        }
      }
      assert.ok(largest > .01, key + ' must move a representative point');
      assert.equal(featureOffset(key, group, 'skin', 18, -80, -40, right).length(), 0, key);
    }
  }
});

const fixture = new URL('../assets/local/standardized/Studio%20character.glb', import.meta.url);
test('reference angles are adjustable and weak suggestions resist extreme dial changes', () => {
  const site={base:[0,0,20],offsets:{}};
  assert.ok(Math.abs(projectPoint(site,{}, {view:'quarterRight',yaw:30})[0]-10)<1e-9);
  const model=[
    {base:[-30,0,0],offsets:{}}, {base:[30,0,0],offsets:{}}, {base:[0,-60,0],offsets:{}},
    {base:[0,-20,0],offsets:{noseLength:[0,-4,0]}},
  ];
  const points=model.map((point,index)=>{
    const [x,y]=projectPoint(point,{},'front');
    return {index,x,y:y+(index===3?20:0),weight:index===3?.15:1};
  });
  assert.ok(Math.abs(fitReferences(model,[{view:'front',points}]).noseLength??0)<.8);
  const original={view:'front',points:points.map(point=>({...point,weight:1}))};
  const supplementary={view:'front',influence:.35,points:original.points};
  assert.ok(Math.abs(matchError(model,[supplementary],{})-.35*matchError(model,[original],{}))<1e-9);
});

test('one front picture is usable once it contains three distinct included landmarks', () => {
  const points=[{index:0,x:10,y:20,weight:1},{index:1,x:30,y:20,weight:1},{index:2,x:20,y:40,weight:.7}];
  assert.equal(usableReference({view:'front',points}),true);
  assert.equal(usableReference({view:'front',points:points.slice(0,2)}),false);
  assert.equal(usableReference({view:'front',points:points.map(p=>({...p,x:15,y:15}))}),false);
});

test('sculpt offsets carry across refits, and symmetry preserves earlier one-sided edits', () => {
  const start={faceFeatures:{eyeHeight:.25},faceAsymmetry:{}};
  const oneSide={eyeHeight:[.5,0]};
  assert.deepEqual(applySculptOffsets(start,oneSide),{faceFeatures:{eyeHeight:.5},faceAsymmetry:{eyeHeight:.25}});
  const refit={faceFeatures:{eyeHeight:-.25},faceAsymmetry:{}};
  assert.deepEqual(applySculptOffsets(refit,oneSide),{faceFeatures:{},faceAsymmetry:{eyeHeight:.25}});
  assert.deepEqual(applySculptOffsets(start,{eyeHeight:[.75,.25]}),{faceFeatures:{eyeHeight:.75},faceAsymmetry:{eyeHeight:.25}});
  const extremeRefit={faceFeatures:{eyeHeight:.75},faceAsymmetry:{}};
  assert.deepEqual(photoFeatureBounds({},oneSide),{eyeHeight:{min:-1,max:.5}});
  assert.deepEqual(applySculptOffsets(extremeRefit,oneSide),{faceFeatures:{eyeHeight:.75},faceAsymmetry:{eyeHeight:.25}});
  const axes=[{key:'tipDepth',x:30,y:0,min:-1,max:1},{key:'noseLength',x:0,y:20,min:-1,max:1}];
  const drag=solveSculptDrag(axes,15,0);
  assert.ok(drag.tipDepth>.4&&drag.tipDepth<.5);
  assert.equal(drag.noseLength,undefined);
  assert.equal(solveSculptDrag(axes,100,0).tipDepth,1);
});

test('standard features preserve a full blink, isolate brows and round-trip the edited head', {skip: !existsSync(fixture)}, async () => {
  // Run against the installed topology, independent of DOM image decoders.
  const { json, binary } = readGlb(readFileSync(fixture));
  json.materials = json.materials.map(({name}) => ({name}));
  const writer = new GlbWriter(json);
  writer.append(binary.subarray(0,json.buffers[0].byteLength));
  const bytes = writer.finish(), template = await loadCharacter(bytes);
  const appearance = {...defaultAppearance(), base:'imported', characterModel:'carrier', headSize:.62,
    identityWeights:{Mishu:.45, Telimia:.4}, faceFeatures:{eyeOpening:.9, irisSize:1, browHeight:-.6, jawWidth:.65}};
  const avatar = assembleAvatar(appearance, new Map([['carrier',template]]));
  try {
    const model=landmarkModel(avatar);
    const target={eyeSpacing:.8,eyeWidth:-.6,tipDepth:.8,chinLength:.6,jawWidth:-.7};
    const refs=['front','left'].map(view=>({view,points:model.map((site,index)=>{
      const [x,y]=projectPoint(site,target,view);
      return {index,x:170+2*x,y:140+2*y,weight:1};
    })}));
    const fitted=fitReferences(model,refs);
    assert.ok(matchError(model,refs,fitted)<matchError(model,refs,{})*.02);
    assert.ok(fitted.tipDepth>.4);
    assert.equal(fitReferences(model,refs.slice(0,1),{tipDepth:.3}).tipDepth,.3);
    const asymmetric={...appearance,faceFeatures:{...appearance.faceFeatures,eyeOpening:0,irisSize:0,mouthCorners:.45},
      faceAsymmetry:{eyeOpening:.9,irisSize:.8,browHeight:.3,mouthCorners:.5}};
    avatar.setIdentity(asymmetric);
    avatar.preview('relaxed', {blink:1,aa:1});
    const dials = template.standardFace.channels;
    assert.equal(dials.length, Object.values(FACE_GROUPS).reduce((sum, group) => sum + Object.keys(group).length, 0));
    const moved = new Set();
    for (const [mesh] of avatar.sourceMeshes) {
      if (mesh.userData.sourceNode !== template.standardFace.node) continue;
      const positions = mesh.geometry.morphAttributes.position;
      for (const { key, index, poses } of dials) {
        const shape = positions[index];
        if (shape.array.some(v => Math.abs(v) > 1e-6)) moved.add(key);
        if (key === 'eyeOpening' || key === 'irisSize') {
          const [expression, corrective] = poses[0];
          assert.equal(mesh.morphTargetInfluences[expression],1);
          assert.equal(mesh.morphTargetInfluences[corrective],mesh.morphTargetInfluences[index]);
          const correction = positions[corrective];
          assert.ok(shape.array.every((v,i) => Math.abs(v + correction.array[i]) < 1e-7), key);
        }
        if (key === 'browHeight' && mesh.material.name !== 'EyeBrows') assert.ok(shape.array.every(v => v === 0));
      }
    }
    assert.equal(moved.size, dials.length);
    const sideDials=template.standardFace.sideChannels;
    const facePosition=avatar.sourceMeshes.get(model.find(site=>site.label==='Nose tip').mesh).geometry.attributes.position;
    const center=facePosition.getX(153), scale=138.17276/(facePosition.getX(53)-facePosition.getX(699));
    for(const [mesh,source] of avatar.sourceMeshes) {
      if(mesh.userData.sourceNode!==template.standardFace.node)continue;
      const {position,normal}=mesh.geometry.morphAttributes;
      const base=source.geometry.attributes.position;
      for(const {key,index,poses} of sideDials) {
        const amount=asymmetric.faceAsymmetry[key]??0;
        assert.equal(mesh.morphTargetInfluences[index],amount);
        const shared=dials.find(channel=>channel.key===key);
        for(let vertex=0;vertex<base.count;vertex++) {
          const x=(base.getX(vertex)-center)*scale;
          if(Math.abs(x)<=6)continue;
          for(const set of [position,normal])for(let axis=0;axis<3;axis++) {
            const i=vertex*3+axis;
            assert.ok(Math.abs(set[shared.index].array[i]+Math.sign(x)*set[index].array[i])<1e-7,
              `${key} changes the unedited side's ${set===position?'position':'normal'} on ${mesh.material.name} at ${x.toFixed(2)} mm, axis ${axis}`);
          }
        }
        for(const [expression,corrective] of poses) {
          assert.equal(mesh.morphTargetInfluences[corrective],amount*mesh.morphTargetInfluences[expression]);
          if(['eyeOpening','irisSize'].includes(key)&&mesh.morphTargetInfluences[expression]===1&&expression===poses[0][0]) {
            assert.ok(position[index].array.every((value,i)=>Math.abs(value+position[corrective].array[i])<1e-7));
          }
        }
      }
    }
    avatar.preview('relaxed', {});
    const left=model.find(site=>site.label==='Left brow'),right=model.find(site=>site.label==='Right brow');
    const beforeLeft=left.mesh.getVertexPosition(left.vertex,new Vector3()).y;
    const beforeRight=right.mesh.getVertexPosition(right.vertex,new Vector3()).y;
    avatar.setIdentity({...asymmetric,faceFeatures:{...asymmetric.faceFeatures,browHeight:-.7},
      faceAsymmetry:{...asymmetric.faceAsymmetry,browHeight:.2}});
    avatar.preview('relaxed', {});
    assert.ok(Math.abs(left.mesh.getVertexPosition(left.vertex,new Vector3()).y-beforeLeft)>.00001);
    assert.ok(Math.abs(right.mesh.getVertexPosition(right.vertex,new Vector3()).y-beforeRight)<1e-7);
    avatar.setIdentity(asymmetric);
    avatar.preview('relaxed', {});
    const reopened = await loadCharacter(exportImportedCharacter(bytes, avatar, template));
    assert.deepEqual(reopened.standardFace.initial,Object.fromEntries(Object.entries(asymmetric.faceFeatures).filter(([,v])=>v)));
    assert.deepEqual(reopened.standardFace.initialAsymmetry,asymmetric.faceAsymmetry);
    assert.deepEqual(reopened.standardFace.channels, dials);
    assert.deepEqual(template.standardFace.initial, {});
  } finally {
    avatar.dispose();
  }
});

