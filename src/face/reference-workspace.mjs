import { angles, fitReferences, landmarkModel, matchedAppearance, matchValues, referenceYaw, supplementalInfluence, usableReference } from './reference-fit.mjs';
import { suggestPoints, supportsAnimeLandmarks } from './reference-image.mjs';
import { detectAnimeLandmarks } from './anime-landmarks.mjs';
import { applySculptOffsets, faceSides, photoFeatureBounds, sculptHandles, sculptLimits, sculptWeights, solveSculptDrag } from './sculpt.mjs';

function readFrame(ref, crop = null) {
  const {bitmap}=ref;
  const region=crop??{x:0,y:0,w:bitmap.width,h:bitmap.height};
  const scale=Math.min(1,640/Math.max(region.w,region.h));
  const surface=document.createElement('canvas');
  surface.width=Math.max(1,Math.round(region.w*scale));
  surface.height=Math.max(1,Math.round(region.h*scale));
  const context=surface.getContext('2d');
  context.drawImage(bitmap,region.x,region.y,region.w,region.h,0,0,surface.width,surface.height);
  return context.getImageData(0,0,surface.width,surface.height);
}

export function openFaceMatch(avatar,appearance,preview) {
  const model=landmarkModel(avatar,{blendIdentities:true}), initial=matchValues(appearance);
  const starting={faceFeatures:{...appearance.faceFeatures},faceAsymmetry:{...appearance.faceAsymmetry},
    identityWeights:{...appearance.identityWeights}};
  const handles=sculptHandles(landmarkModel(avatar,{sculpt:true}));
  const el=name=>document.getElementById('match-'+name);
  const workspace=el('workspace'), layout=workspace.parentElement, header=document.querySelector('.top-actions');
  const canvas=el('canvas'), ctx=canvas.getContext('2d');
  const liveCanvas=document.getElementById('view');
  const picture=el('picture'), point=el('point'), status=el('status');
  const refs=[];
  let photoFit=null,drag=null,framing=false,loading=false,active=true,eyeGuide=null,placeSelected=false;
  let sculpting=false,stroke=null,offsets={};
  let previewFrame=0, settleTimer=0, imageDrawn=null, stable=true;
  const current=()=>refs[picture.selectedIndex];
  const analyzing=()=>loading||refs.some(ref=>ref.analyzing);
  const hasDraft=()=>Boolean(photoFit)||Object.keys(offsets).length>0;
  const fitBase=()=>photoFit??starting;
  const combined=()=>({...fitBase(),...applySculptOffsets(fitBase(),offsets)});

  function report(message='') {
    status.textContent=message;
    status.hidden=!message;
  }
  function refreshActions() {
    const reason=analyzing()?'Analyzing pictures…':framing?'Finish framing the picture.':
      drag||stroke?'Release the landmark or sculpt handle.':!stable?'Updating the fit…':
      !hasDraft()?refs.length?'Include at least three distinct landmarks in a picture.':'Add a picture or sculpt the face.':'';
    el('apply').disabled=Boolean(reason);
    if(el('apply-reason').textContent!==reason)el('apply-reason').textContent=reason;
    el('apply-reason').hidden=!reason;
    el('compare-label').hidden=!hasDraft();
    const guidance=sculpting?(el('compare').checked&&hasDraft()?'Return to the draft face to sculpt.':
      'Drag a handle on the character to reshape that feature. Drag outside the handles to orbit.'):
      !refs.length?'Add a face picture to start. A front view works well.':
      'Adjust landmarks on the picture. Apply the fit when ready, or choose Sculpt to refine the live face.';
    if(el('guide').textContent!==guidance)el('guide').textContent=guidance;
  }
  function refresh() {
    const ref=current();
    el('tools').hidden=!ref;
    refreshActions();
    preview.select(ref && !sculpting && !framing && !eyeGuide?model[ref.points[point.selectedIndex]?.index]:null);
    if(!ref)return;
    const image=framing?ref.overview:ref.image;
    if(canvas.width!==image.width||canvas.height!==image.height) {
      canvas.width=image.width; canvas.height=image.height;
    }
    if(imageDrawn!==image){
      // Reuse the unmarked image when dragging points on the same picture.
      imageDrawn=image;
      base.width=image.width;base.height=image.height;
      base.getContext('2d').putImageData(image,0,0);
    }
    ctx.clearRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(base,0,0);
    el('view').value=ref.view;
    el('yaw').value=referenceYaw(ref);
    el('degrees').value=referenceYaw(ref)+'°';
    el('supplement').checked=ref.influence===supplementalInfluence;
    el('crop').textContent=framing?'Cancel framing':'Frame face';
    el('eyes').disabled=framing||Math.abs(referenceYaw(ref))>=75;
    el('eyes').textContent=eyeGuide?'Cancel eye guide':'Guide with eyes';
    const detected=ref.points.filter(point=>point.detected&&!point.edited).length;
    const explanation=framing?'Drag a box around the face from brows to chin.':
      eyeGuide?.length===0?'Click the center of the pupil on the left side of the picture.':
      eyeGuide?.length===1?'Click the center of the pupil on the right side of the picture.':!supportsAnimeLandmarks(ref)
      ? 'Drag landmarks to the visible features. Clear Include for any features you can’t see.'
      : ref.analyzing?'Analyzing anime landmarks…'
      : detected?`${detected} anime landmarks suggested. Drag them onto the matching features, or choose a landmark and click its location.`
      : ref.analysisFailed?'The offline detector could not start. Place the landmarks by hand.'
      : 'Frame the face for anime landmark suggestions, or place landmarks by hand.';
    if(el('landmark-source').textContent!==explanation)el('landmark-source').textContent=explanation;
    const radius=Math.max(2.8,canvas.width*.01),selected=point.selectedIndex;
    if(!framing&&!sculpting) ref.points.forEach((p,i)=>{
      ctx.beginPath();ctx.arc(p.x,p.y,radius,0,Math.PI*2);
      ctx.fillStyle=i===selected?'#ffcf45':!p.weight?'#999':p.edited?'#16bca9':'#def1ef';
      ctx.fill();
      ctx.strokeStyle='#162c2c';ctx.lineWidth=1.2;ctx.stroke();
    });
    if(eyeGuide?.length===1) {
      ctx.beginPath();ctx.arc(eyeGuide[0].x,eyeGuide[0].y,radius,0,Math.PI*2);
      ctx.fillStyle='#ffcf45';ctx.fill();
    }
    el('use').checked=Boolean(ref.points[selected]?.weight);
    if (drag?.crop) {
      ctx.strokeStyle='#ffcf45';ctx.lineWidth=2;
      ctx.strokeRect(drag.x,drag.y,drag.endX-drag.x,drag.endY-drag.y);
    }
  }
  const base=document.createElement('canvas');
  function selectPicture(selectedIndex) {
    framing=false;drag=null;eyeGuide=null;placeSelected=false;
    point.replaceChildren(...(current()?.points??[]).map(p=>new Option(model[p.index].label)));
    if(selectedIndex!==undefined&&selectedIndex>=0)point.selectedIndex=selectedIndex;
    if(!sculpting && current())preview.yaw(referenceYaw(current()));
    refresh();
  }
  function showFace() {
    const comparing=el('compare').checked&&hasDraft();
    preview.display(!comparing&&hasDraft()?combined():null);
    preview.sculptVisible(sculpting&&!comparing);
  }
  function solve(quick) {
    if(stroke)return;
    const usable=refs.filter(usableReference);
    try {
      const asymmetry=starting.faceAsymmetry;
      const bounds=photoFeatureBounds(asymmetry,offsets);
      photoFit=usable.length?{...matchedAppearance(fitReferences(model,usable,initial,{quick,bounds})),faceAsymmetry:asymmetry}:null;
      showFace();
    } catch(error) {
      photoFit=null;showFace();report('Could not update the preview. '+error.message);
    }
    stable=!quick;
    refreshActions();
  }
  function updateFit() {
    stable=false;
    if(!previewFrame)previewFrame=requestAnimationFrame(()=>{previewFrame=0;solve(true);});
    clearTimeout(settleTimer);
    settleTimer=setTimeout(()=>{
      cancelAnimationFrame(previewFrame);previewFrame=0;
      if(!drag?.point)solve(false);
    },120);
    refreshActions();
  }
  function setTarget(p,pos,weight=1) {
    if(el('compare').checked)el('compare').checked=false;
    Object.assign(p,pos,{weight,edited:true});
    updateFit();
  }
  function changeMode(sculpt) {
    if(stroke)preview.cancelSculptDrag();
    if(sculpt&&framing){framing=false;drag=null;report();}
    if(sculpt)eyeGuide=null;
    sculpting=sculpt;
    for(const [name,selected] of [['mode-sculpt',sculpt],['mode-match',!sculpt]]) {
      el(name).classList.toggle('selected',selected);
      el(name).setAttribute('aria-pressed',String(selected));
    }
    el('sculpt-tools').hidden=!sculpt;
    for(const name of ['angle','turn','landmark-tools','landmark-source','reference-actions'])el(name).hidden=sculpt;
    canvas.toggleAttribute('data-sculpting',sculpt);
    canvas.setAttribute('aria-label',sculpt?'Reference picture':'Reference landmarks');
    canvas.tabIndex=sculpt?-1:0;
    if(sculpt)el('sculpt-view').value='current';
    else if(current())preview.yaw(referenceYaw(current()));
    showFace();refresh();
  }
  function startSculpt(handle,response) {
    if(!sculpting||drag||stroke)return false;
    const face=combined();
    const axes=handle.keys.map(key=>{
      const weights=sculptWeights(key,handle.side,el('symmetry').checked);
      return {key,weights,...response(key,weights),...sculptLimits(face,key,weights)};
    }).filter(({x,y})=>Math.hypot(x,y)>.15);
    if(!axes.length)return false;
    stroke={axes,face,start:offsets,base:fitBase()};
    refreshActions();
    return true;
  }
  function moveSculpt(dx,dy) {
    const changes=solveSculptDrag(stroke.axes,dx,dy);
    offsets={...stroke.start};
    for(const {key,weights} of stroke.axes) {
      if(!Object.hasOwn(changes,key))continue;
      const shown=faceSides(stroke.face,key), base=faceSides(stroke.base,key);
      const delta=weights.map((weight,i)=>shown[i]-base[i]+weight*changes[key]);
      if(delta.some(value=>Math.abs(value)>1e-8))offsets[key]=delta;
      else delete offsets[key];
    }
    showFace();refreshActions();
  }
  function finishSculpt(cancel) {
    if(!stroke)return;
    if(cancel)offsets=stroke.start;
    stroke=null;
    if(!active)return;
    if(!stable)updateFit();
    showFace();refreshActions();
  }
  function freeView() {
    if(sculpting)el('sculpt-view').value='current';
  }
  function suggest(ref, preserve=false) {
    const previous=new Map(ref.points?.filter(p=>p.edited||p===drag?.point).map(p=>[p.index,p]));
    ref.points=suggestPoints(model,initial,ref).map(p=>preserve?previous.get(p.index)??p:p);
  }
  async function analyze(ref, crop, display) {
    const image=ref.image;
    ref.analyzing=true;ref.analysisFailed=false;
    try {
      const marks=await detectAnimeLandmarks(ref.bitmap,crop);
      if (ref.image!==image || !active || !refs.includes(ref)) return;
      ref.anime=marks.map(mark=>({x:(mark.x-display.x)*image.width/display.w,
        y:(mark.y-display.y)*image.height/display.h,score:mark.score}));
    } catch {
      if (ref.image===image) {ref.anime=null;ref.analysisFailed=true;}
    } finally {
      if (ref.image===image && active && refs.includes(ref)) {
        ref.analyzing=false;
        suggest(ref,true);updateFit();refresh();
      }
    }
  }
  el('files').onchange=async event=>{
    const input=event.target,files=Array.from(input.files);
    input.value='';input.disabled=true;loading=true;report();refresh();
    for (const file of files) {
      let bitmap;
      try {
        bitmap=await createImageBitmap(file);
        if(!active)break;
        const ref={view:'front',bitmap};
        ref.overview=ref.image=readFrame(ref);
        if (refs.some(({overview})=>overview?.width===ref.overview.width&&overview.height===ref.overview.height&&
          overview.data.every((channel,index)=>channel===ref.overview.data[index]))) {
          report('This picture is already loaded. Add a different view of the same character.');
          continue;
        }
        const {width:w,height:h}=ref.image;
        ref.crop={x:w*.18,y:h*.32,w:w*.64,h:h*.54};
        suggest(ref);
        refs.push(ref);picture.add(new Option(file.name));picture.selectedIndex=refs.length-1;
        bitmap=null;
        const display={x:0,y:0,w:ref.bitmap.width,h:ref.bitmap.height};
        const prediction=analyze(ref,{x:display.w*.23,y:display.h*.29,w:display.w*.53,h:display.h*.45},display);
        selectPicture();updateFit();
        await prediction;
      } catch {if(active)report('Could not read '+file.name+'. Try a PNG, JPEG or WebP picture.');}
      finally {bitmap?.close();}
    }
    if(!active)return;
    input.disabled=false;loading=false;refresh();
  };
  picture.onchange=()=>{report();selectPicture();};
  el('mode-match').onclick=()=>changeMode(false);
  el('mode-sculpt').onclick=()=>changeMode(true);
  el('sculpt-view').onchange=()=>{
    const angle=el('sculpt-view').value;
    if(Object.hasOwn(angles,angle))preview.yaw(angles[angle]);
  };
  el('compare').onchange=()=>{showFace();refreshActions();};
  el('supplement').onchange=()=>{
    current().influence=el('supplement').checked?supplementalInfluence:1;
    updateFit();refresh();
  };
  el('remove').onclick=()=>{
    current().bitmap?.close();
    const index=picture.selectedIndex;
    refs.splice(index,1);picture.remove(index);picture.selectedIndex=Math.min(index,refs.length-1);
    report();selectPicture();updateFit();
  };
  el('view').onchange=()=>{
    const ref=current();ref.view=el('view').value;ref.yaw=angles[ref.view];suggest(ref,true);
    report();selectPicture();updateFit();
  };
  el('yaw').oninput=()=>{
    el('degrees').value=el('yaw').value+'°';
    if(!sculpting)preview.yaw(Number(el('yaw').value));
  };
  el('yaw').onchange=()=>{
    const ref=current(),selected=ref.points[point.selectedIndex]?.index;
    ref.yaw=Number(el('yaw').value);suggest(ref,true);
    report();selectPicture(ref.points.findIndex(p=>p.index===selected));updateFit();
  };
  point.onchange=()=>{placeSelected=true;refresh();};
  el('use').onchange=()=>{
    const p=current().points[point.selectedIndex];
    setTarget(p,{x:p.x,y:p.y},el('use').checked?1:0);refresh();
  };
  el('crop').onclick=()=>{
    framing=!framing;eyeGuide=null;drag=null;refresh();
    report();
  };
  el('eyes').onclick=()=>{
    eyeGuide=eyeGuide?null:[];
    report();
    refresh();
  };
  function location(event) {
    const r=canvas.getBoundingClientRect();
    return {x:Math.max(0,Math.min(canvas.width-1,(event.clientX-r.left)*canvas.width/r.width)),
      y:Math.max(0,Math.min(canvas.height-1,(event.clientY-r.top)*canvas.height/r.height))};
  }
  canvas.onpointerdown=event=>{
    if(event.button!==0||drag||stroke||sculpting)return;
    const ref=current(),pos=location(event);
    if(eyeGuide) {
      if(eyeGuide.length&&pos.x<=eyeGuide[0].x) {
        report('Click the pupil to the right of your first point.');
        return;
      }
      eyeGuide.push(pos);
      if(eyeGuide.length===2) {
        ref.eyeGuide=eyeGuide;eyeGuide=null;
        for(const p of ref.points) if(model[p.index].label.endsWith('pupil')) p.edited=false;
        suggest(ref,true);updateFit();
        report('Eye guide set. Check the other suggested landmarks.');
      }
      refresh();return;
    }
    if(framing) {
      canvas.setPointerCapture(event.pointerId);
      drag={...pos,crop:true,endX:pos.x,endY:pos.y};return;
    }
    let nearest=placeSelected?point.selectedIndex:-1,limit=canvas.width*.035;
    if(!placeSelected)ref.points.forEach((p,i)=>{const d=Math.hypot(p.x-pos.x,p.y-pos.y);if(d<limit){nearest=i;limit=d;}});
    if(nearest<0)return;
    canvas.setPointerCapture(event.pointerId);
    point.selectedIndex=nearest;
    const p=ref.points[nearest];
    drag={point:p,x:placeSelected?0:p.x-pos.x,y:placeSelected?0:p.y-pos.y};
    if(placeSelected)setTarget(p,pos);
    placeSelected=false;
    report();refresh();
  };
  canvas.onpointermove=event=>{
    if(!drag)return;
    const pos=location(event);
    if(drag.crop){drag.endX=pos.x;drag.endY=pos.y;}
    else setTarget(drag.point,{x:Math.max(0,Math.min(canvas.width-1,pos.x+drag.x)),
      y:Math.max(0,Math.min(canvas.height-1,pos.y+drag.y))});
    refresh();
  };
  canvas.onpointercancel=canvas.onlostpointercapture=()=>{
    if(!drag)return;
    drag=null;updateFit();refresh();
  };
  canvas.onpointerup=event=>{
    if(drag?.crop){
      const ref=current(),pos=location(event),w=Math.abs(pos.x-drag.x),h=Math.abs(pos.y-drag.y);
      if(w>10&&h>10){
        const sx=ref.bitmap.width/ref.overview.width, sy=ref.bitmap.height/ref.overview.height;
        const x=Math.min(pos.x,drag.x)*sx, y=Math.min(pos.y,drag.y)*sy;
        const region={x,y,w:w*sx,h:h*sy};
        // Leave room around the crop so anchors near its edges can still be adjusted.
        const left=Math.max(0,x-region.w*.12),top=Math.max(0,y-region.h*.12);
        const display={x:left,y:top,w:Math.min(ref.bitmap.width,x+region.w*1.12)-left,
          h:Math.min(ref.bitmap.height,y+region.h*1.12)-top};
        ref.image=readFrame(ref,display);
        const dx=ref.image.width/display.w,dy=ref.image.height/display.h;
        ref.crop={x:(x-left)*dx,y:(y-top)*dy,w:region.w*dx,h:region.h*dy};
        ref.eyeGuide=null;ref.anime=null;suggest(ref);updateFit();framing=false;
        report();
        void analyze(ref,region,display);
      }
    }
    if(drag?.point){drag=null;updateFit();}
    drag=null;refresh();
  };
  canvas.onkeydown=event=>{
    const directions={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
    const movement=directions[event.key],ref=current(),p=ref?.points[point.selectedIndex];
    if(!movement||!p||framing||eyeGuide||sculpting)return;
    event.preventDefault();
    const step=event.shiftKey?5:1;
    const [dx,dy]=movement;
    setTarget(p,{x:Math.max(0,Math.min(canvas.width-1,p.x+dx*step)),
      y:Math.max(0,Math.min(canvas.height-1,p.y+dy*step))});
    refresh();
  };
  function close(face=null) {
    active=false;
    cancelAnimationFrame(previewFrame);clearTimeout(settleTimer);
    for(const ref of refs)ref.bitmap?.close();
    refs.length=0;photoFit=null;imageDrawn=null;base.width=base.height=1;
    picture.replaceChildren();point.replaceChildren();
    canvas.width=canvas.height=1;
    document.removeEventListener('keydown',escape);
    liveCanvas.removeEventListener('pointerdown',freeView);
    el('viewport-head').hidden=workspace.hidden=true;
    layout.classList.remove('matching');header.inert=false;
    preview.finish(face);
  }
  function escape(event) {
    if(event.key!=='Escape')return;
    event.preventDefault();
    if(stroke)preview.cancelSculptDrag();
    else close();
  }
  el('apply').onclick=()=>{
    if(!el('apply').disabled)close(combined());
  };
  el('cancel').onclick=()=>close();
  el('files').disabled=false;el('compare').checked=false;el('symmetry').checked=true;
  el('symmetry').disabled=!avatar.standard.faceFeatures.sideChannels.length;
  el('symmetry').parentElement.title=el('symmetry').disabled?'This head supports symmetric editing.':'';
  preview.handles(handles,{start:startSculpt,move:moveSculpt,finish:finishSculpt});
  report();changeMode(false);
  layout.classList.add('matching');header.inert=true;
  el('viewport-head').hidden=workspace.hidden=false;
  preview.begin();preview.yaw(0);
  document.addEventListener('keydown',escape);
  liveCanvas.addEventListener('pointerdown',freeView);
  el('files').focus({preventScroll:true});
}

