import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { FIT_POINTS } from './body/traits.mjs';
import { isLandmarkVisible } from './face/reference-fit.mjs';

const directions = { front: [0, 0, 1], threeQuarter: [.55, .03, .84], side: [1, 0, 0], back: [0, 0, -1] };
const defaultShots = {
  portrait: { y: 1.51, height: .76, width: .65 },
  full: { y: .89, height: 1.96, width: 2 },
  thumbnail: { y: 1.57, height: .47, width: .47 },
  faceMatch: { y: 1.57, height: .47, width: .47 },
};

function shotFor(mode, model, aspect, fov) {
  let { y, height, width } = defaultShots[mode];
  let x = 0, z = 0;
  if (model && Number.isFinite(model.minY) && Number.isFinite(model.maxY) && model.maxY > model.minY) {
    const stature = model.maxY - model.minY;
    const head = model.headSize > 0 && Number.isFinite(model.headSize) ? model.headSize : stature * .17;
    const headY = Number.isFinite(model.headY) ? model.headY : model.maxY - head * .5;
    x = Number.isFinite(model.centerX) ? model.centerX : 0;
    z = Number.isFinite(model.centerZ) ? model.centerZ : 0;
    if (mode !== 'full') {
      if (Number.isFinite(model.headX)) x = model.headX;
      if (Number.isFinite(model.headZ)) z = model.headZ;
    }
    if (mode === 'full') {
      y = (model.minY + model.maxY) / 2;
      height = stature * 1.08;
      width = (Number.isFinite(model.width) && model.width > 0 ? model.width : stature) * 1.08;
    } else if (mode === 'portrait') {
      y = headY - head * .18;
      height = head * 2.45;
      width = head * 2.1;
    } else if (mode === 'faceMatch') {
      y = headY;
      height = head * 1.85;
      width = head * 1.58;
    } else {
      y = headY;
      height = width = head * 1.58;
    }
  }
  const distance = Math.max(height, width / aspect) * 1.12 / (2 * Math.tan(THREE.MathUtils.degToRad(fov) / 2));
  return { target: new THREE.Vector3(x, y, z), distance };
}

const bones = [
  ['head', 'neck'], ['neck', 'shoulderCenter'], ['shoulderCenter', 'hipCenter'],
  ['leftUpperArm', 'rightUpperArm'], ['leftUpperLeg', 'rightUpperLeg'],
  ...['left', 'right'].flatMap(side => [
    [side + 'UpperArm', side + 'LowerArm'], [side + 'LowerArm', side + 'Hand'],
    [side + 'UpperLeg', side + 'LowerLeg'], [side + 'LowerLeg', side + 'Foot'],
  ]),
];

/** Keep the landmark drawing in screen pixels so joints stay legible at any zoom. */
function createFitGuide(canvas, camera) {
  const overlay = canvas.ownerDocument.createElement('canvas');
  overlay.className = 'fit-overlay';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.hidden = true;
  canvas.after(overlay);
  const ctx = overlay.getContext('2d');
  const hint = canvas.parentElement?.querySelector('#camera-hint');
  const normalHint = hint?.textContent;
  const ray = new THREE.Raycaster();
  const plane = new THREE.Plane();
  const projected = new THREE.Vector3();
  let points = {}, selected, onPlace, tap = null;

  function set(landmarks, selectedPoint, callback) {
    points = {};
    selected = selectedPoint;
    onPlace = callback;
    tap = null;
    for (const key of Object.keys(FIT_POINTS)) {
      const xyz = landmarks?.[key];
      if (xyz?.length === 3 && xyz.every(Number.isFinite)) {
        points[key] = { world: new THREE.Vector3(...xyz), screen: new THREE.Vector2() };
      }
    }
    for (const [joint, left, right] of [
      ['shoulderCenter', 'leftUpperArm', 'rightUpperArm'], ['hipCenter', 'leftUpperLeg', 'rightUpperLeg'],
    ]) {
      if (points[left] && points[right]) {
        const world = points[left].world.clone().lerp(points[right].world, .5);
        points[joint] = { world, screen: new THREE.Vector2() };
      }
    }
    const active = Object.hasOwn(FIT_POINTS, selected) && Object.hasOwn(points, selected);
    canvas.classList.toggle('fitting', active);
    overlay.hidden = !active;
    if (hint) hint.textContent = active ? 'Place ' + FIT_POINTS[selected].toLowerCase() + ' · Drag to orbit' : normalHint;
  }

  function draw(w, h, ratio) {
    if (overlay.hidden || !ctx) return;
    const pxWidth = Math.max(1, Math.round(w * ratio)), pxHeight = Math.max(1, Math.round(h * ratio));
    if (overlay.width !== pxWidth || overlay.height !== pxHeight) {
      overlay.width = pxWidth;
      overlay.height = pxHeight;
    }
    ctx.setTransform(pxWidth / w, 0, 0, pxHeight / h, 0, 0);
    ctx.clearRect(0, 0, w, h);
    for (const joint of Object.values(points)) {
      projected.copy(joint.world).project(camera);
      joint.visible = projected.z >= -1 && projected.z <= 1;
      joint.screen.set((projected.x + 1) * w / 2, (1 - projected.y) * h / 2);
    }
    ctx.beginPath();
    ctx.lineCap = 'round';
    for (const [from, to] of bones) {
      const a = points[from], b = points[to];
      if (!a?.visible || !b?.visible) continue;
      ctx.moveTo(a.screen.x, a.screen.y);
      ctx.lineTo(b.screen.x, b.screen.y);
    }
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(248,255,248,.75)';
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#366e5e';
    ctx.stroke();
    function dot(point, radius, fill, stroke) {
      ctx.beginPath();
      ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    for (const id of Object.keys(FIT_POINTS)) {
      const joint = points[id];
      if (joint?.visible && id !== selected) dot(joint.screen, 4, '#e1f4e8', '#244b43');
    }
    const current = points[selected];
    if (current?.visible) {
      dot(current.screen, 8, '#3e493b', '#fff9e4');
      dot(current.screen, 5, '#ffd074', '#4d4a38');
      const {x, y} = current.screen;
      if (x < 0 || x > w || y < 0 || y > h) return;
      const label = FIT_POINTS[selected];
      ctx.font = '600 12px "Segoe UI", sans-serif';
      const labelX = Math.max(5, Math.min(w - ctx.measureText(label).width - 5, x + 12));
      const labelY = Math.max(15, Math.min(h - 5, y - 6));
      ctx.lineJoin = 'round';
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#fff9e7';
      ctx.strokeText(label, labelX, labelY);
      ctx.fillStyle = '#363f31';
      ctx.fillText(label, labelX, labelY);
    }
  }

  function pointerDown(event) {
    tap = null;
    if (overlay.hidden || typeof onPlace !== 'function' || !event.isPrimary || event.button !== 0 ||
        event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    tap = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }
  function pointerMove(event) {
    if (tap?.id === event.pointerId && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 5) tap = null;
  }
  function pointerUp(event) {
    pointerMove(event);
    if (tap?.id !== event.pointerId) return;
    tap = null;
    const bounds = canvas.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) return;
    const ndc = new THREE.Vector2(
      (event.clientX - bounds.left) * 2 / bounds.width - 1,
      1 - (event.clientY - bounds.top) * 2 / bounds.height,
    );
    const normal = camera.getWorldDirection(new THREE.Vector3());
    plane.setFromNormalAndCoplanarPoint(normal, points[selected].world);
    ray.setFromCamera(ndc, camera);
    const hit = ray.ray.intersectPlane(plane, new THREE.Vector3());
    if (hit) onPlace(selected, hit.toArray());
  }
  function cancelTap() { tap = null; }
  const events = {pointerdown:pointerDown, pointermove:pointerMove, pointerup:pointerUp, pointercancel:cancelTap, lostpointercapture:cancelTap};
  for (const [name, handler] of Object.entries(events)) canvas.addEventListener(name, handler, true);
  return {
    set, draw,
    dispose() {
      set(null);
      for (const [name, handler] of Object.entries(events)) canvas.removeEventListener(name, handler, true);
      overlay.remove();
    },
  };
}

export function createViewport(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, .01, 100);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.minDistance = .35;
  controls.maxDistance = 12;
  scene.add(new THREE.HemisphereLight(0xfff5f0, 0x8c859d, 2));
  function addLight(color, intensity, x, y, z) {
    const light = new THREE.DirectionalLight(color, intensity);
    light.position.set(x, y, z);
    scene.add(light);
  }
  addLight(0xfff4ea, 2.1, 3, 5, 4);
  addLight(0xd6e0ff, .75, -4, 2, 2);
  addLight(0xf1dcff, 1.1, -2, 4, -4);
  const grid = new THREE.GridHelper(4, 40, 0xaaa3b5, 0xd4cfd8);
  grid.material.transparent = true;
  grid.material.opacity = .36;
  scene.add(grid);
  let model = null, framing = null, frame = 'portrait', tick = null, raf, disposed = false;
  let reference = null;
  const guide = createFitGuide(canvas, camera);
  const faceMarker = document.getElementById('match-preview-point');
  const sculptOverlay = document.getElementById('match-sculpt-overlay');
  const projected = new THREE.Vector3();
  let faceLandmark = null;
  let sculptHandles=[],sculptDrag=null;

  function pointOnCamera(site, activeCamera) {
    return site.mesh.getVertexPosition(site.vertex,projected).applyMatrix4(site.mesh.matrixWorld).project(activeCamera);
  }
  function handleResponse(site,key,[left,right]) {
    const {morphTargetDictionary:names,morphTargetInfluences:weights}=site.mesh;
    const mean=names['Feature/'+key],side=names['FaceSide/'+key];
    if(mean===undefined)return {x:0,y:0};
    const {x,y}=pointOnCamera(site,camera), previous=weights[mean], oldSide=weights[side];
    try {
      weights[mean]+=(left+right)*.5;
      if(side!==undefined)weights[side]+=(left-right)*.5;
      const changed=pointOnCamera(site,camera);
      return {x:(changed.x-x)*canvas.clientWidth/2,y:(y-changed.y)*canvas.clientHeight/2};
    } finally {
      weights[mean]=previous;
      if(side!==undefined)weights[side]=oldSide;
    }
  }

  function drawSculptHandles() {
    if(!sculptOverlay||sculptOverlay.hidden)return;
    const center=reference.target;
    const yaw=THREE.MathUtils.radToDeg(Math.atan2(center.x-camera.position.x,camera.position.z-center.z));
    for(const {handle,button} of sculptHandles) {
      const {x,y,z}=pointOnCamera(handle.site,camera);
      button.hidden=button!==sculptDrag?.button && (Math.abs(yaw)>100||Math.abs(x)>1||Math.abs(y)>1||Math.abs(z)>1||
        !isLandmarkVisible(handle.site.label,yaw));
      if(!button.hidden) {
        button.style.left=`${(x+1)*50}%`;
        button.style.top=`${(1-y)*50}%`;
      }
    }
  }

  function endSculptDrag(cancel=false) {
    if(!sculptDrag)return;
    const {button,pointer,finish}=sculptDrag;
    sculptDrag=null;
    controls.enabled=true;
    delete button.dataset.dragging;
    if(pointer!==undefined && button.hasPointerCapture(pointer))button.releasePointerCapture(pointer);
    finish(cancel);
  }

  function setSculptHandles(handles,callbacks) {
    endSculptDrag(true);
    if(!sculptOverlay)return;
    sculptHandles=handles.map(handle=>{
      const button=document.createElement('button');
      button.type='button';button.className='match-sculpt-handle';button.hidden=true;
      button.title=handle.site.label;button.setAttribute('aria-label','Sculpt '+handle.site.label);
      const begin=()=>callbacks.start(handle,(key,weights)=>handleResponse(handle.site,key,weights));
      button.onpointerdown=event=>{
        if(event.button!==0||sculptDrag||!begin())return;
        button.setPointerCapture(event.pointerId);
        sculptDrag={button,pointer:event.pointerId,x:event.clientX,y:event.clientY,finish:callbacks.finish};
        button.dataset.dragging='';controls.enabled=false;
      };
      button.onpointermove=event=>{
        if(sculptDrag?.button===button&&event.pointerId===sculptDrag.pointer) {
          callbacks.move(event.clientX-sculptDrag.x,event.clientY-sculptDrag.y);
        }
      };
      button.onpointerup=event=>{if(sculptDrag?.pointer===event.pointerId)endSculptDrag();};
      button.onpointercancel=button.onlostpointercapture=event=>{if(sculptDrag?.pointer===event.pointerId)endSculptDrag(true);};
      button.onkeydown=event=>{
        const direction={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
        if(!direction||sculptDrag||!begin())return;
        event.preventDefault();
        const step=event.shiftKey?6:2;
        callbacks.move(direction[0]*step,direction[1]*step);
        callbacks.finish(false);
      };
      return {handle,button};
    });
    sculptOverlay.replaceChildren(...sculptHandles.map(({button})=>button));
    sculptOverlay.hidden=true;
  }

  function lookFrom(direction, target, distance) {
    // Consume pending orbit inertia before choosing an exact front or profile view.
    const damping = controls.enableDamping;
    controls.enableDamping = false;
    controls.update();
    controls.target.copy(target);
    camera.position.copy(target).addScaledVector(direction, distance);
    controls.update();
    camera.updateMatrixWorld();
    controls.enableDamping = damping;
  }
  function updateReference(recenter = false, holdCamera = false) {
    const next = shotFor(frame, framing, camera.aspect, camera.fov);
    const span = Math.max(framing?.maxY - framing?.minY || 0, framing?.width || 0);
    controls.minDistance = span > 0 ? Math.max(.001, span * .07) : .35;
    controls.maxDistance = Math.max(span > 0 ? span * 12 : 12, next.distance * 2);
    if (holdCamera) {
      const currentDistance = camera.position.distanceTo(controls.target);
      controls.minDistance = Math.min(controls.minDistance, currentDistance);
      controls.maxDistance = Math.max(controls.maxDistance, currentDistance);
    }
    camera.near = span > 0 ? Math.max(.0001, span * .001) : .01;
    camera.far = Math.max(100, controls.maxDistance * 4);
    camera.updateProjectionMatrix();
    if (!reference || recenter) {
      const direction = reference ? camera.position.clone().sub(controls.target).normalize() : new THREE.Vector3(...directions.front);
      lookFrom(direction, next.target, next.distance);
    } else if (!holdCamera) {
      // Move the artist's pan and zoom with the frame while leaving their orbit direction intact.
      const ratio = next.distance / reference.distance;
      camera.position.sub(reference.target).multiplyScalar(ratio).add(next.target);
      controls.target.sub(reference.target).multiplyScalar(ratio).add(next.target);
      camera.lookAt(controls.target);
      camera.updateMatrixWorld();
    }
    reference = next;
  }
  function resize() {
    const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
    const ratio = renderer.getPixelRatio();
    if (canvas.width !== Math.floor(w * ratio) || canvas.height !== Math.floor(h * ratio)) {
      renderer.setSize(w, h, false);
    }
    if (camera.aspect !== w / h || !reference) {
      camera.aspect = w / h;
      updateReference();
    }
  }
  function loop() {
    if (disposed) return;
    resize();
    if (tick) tick();
    if(!sculptDrag)controls.update();
    renderer.render(scene, camera);
    guide.draw(Math.max(1,canvas.clientWidth), Math.max(1,canvas.clientHeight), renderer.getPixelRatio());
    if(faceLandmark && faceMarker) {
      const {x,y,z}=pointOnCamera(faceLandmark,camera);
      faceMarker.hidden=Math.abs(x)>1 || Math.abs(y)>1 || Math.abs(z)>1;
      faceMarker.style.left=`${(x+1)*50}%`;
      faceMarker.style.top=`${(1-y)*50}%`;
    }
    drawSculptHandles();
    raf = requestAnimationFrame(loop);
  }
  function setFraming(value, holdCamera = false) {
    framing = value ?? null;
    updateReference(false, holdCamera);
  }
  function setModel(group, bounds, holdCamera = false) {
    const changed = model !== group;
    if (changed) {
      if (model) scene.remove(model);
      model = group;
      if (model) scene.add(model);
    }
    if (bounds !== undefined || changed) setFraming(bounds, holdCamera);
  }
  function renderPortrait(group, bounds = group === model ? framing : null, yawDegrees = 0) {
    const oldParent = group.parent;
    const oldIndex = oldParent?.children.indexOf(group);
    const oldVisible = group.visible;
    const mountedVisible = model?.visible;
    const oldGrid = grid.visible;
    const oldSize = renderer.getSize(new THREE.Vector2());
    const oldRatio = renderer.getPixelRatio();
    const oldTarget = renderer.getRenderTarget();
    const shot = shotFor('thumbnail', bounds, 1, 30);
    const thumbnailCamera = new THREE.PerspectiveCamera(30, 1, .001, 100);
    thumbnailCamera.far = Math.max(100, shot.distance * 8);
    thumbnailCamera.updateProjectionMatrix();
    thumbnailCamera.position.copy(shot.target);
    const yaw = THREE.MathUtils.degToRad(yawDegrees);
    thumbnailCamera.position.x -= Math.sin(yaw) * shot.distance;
    thumbnailCamera.position.z += Math.cos(yaw) * shot.distance;
    thumbnailCamera.lookAt(shot.target);
    try {
      if (model && model !== group) model.visible = false;
      scene.add(group);
      group.visible = true;
      grid.visible = false;
      renderer.setRenderTarget(null);
      renderer.setPixelRatio(1);
      renderer.setSize(256, 256, false);
      renderer.render(scene, thumbnailCamera);
      return canvas.toDataURL('image/png');
    } finally {
      scene.remove(group);
      if (oldParent) {
        oldParent.add(group);
        if (oldIndex >= 0) {
          oldParent.children.splice(oldParent.children.indexOf(group), 1);
          oldParent.children.splice(oldIndex, 0, group);
        }
      }
      group.visible = oldVisible;
      if (model && model !== group) model.visible = mountedVisible;
      grid.visible = oldGrid;
      renderer.setPixelRatio(oldRatio);
      renderer.setSize(oldSize.x, oldSize.y, false);
      renderer.setRenderTarget(oldTarget);
    }
  }
  resize();
  loop();
  return {
    renderer, camera, setModel, setFraming, setFitGuide: guide.set,
    setFrame(value) {
      if (value !== 'portrait' && value !== 'full') return;
      frame = value;
      updateReference(true);
    },
    setView(value) {
      if (!Object.hasOwn(directions, value)) return;
      const direction = new THREE.Vector3(...directions[value]).normalize();
      lookFrom(direction, controls.target.clone(), camera.position.distanceTo(controls.target));
    },
    setYaw(degrees) {
      const yaw=THREE.MathUtils.degToRad(degrees);
      lookFrom(new THREE.Vector3(-Math.sin(yaw),0,Math.cos(yaw)),controls.target.clone(),camera.position.distanceTo(controls.target));
    },
    beginFaceMatch() {
      const previous=frame,target=controls.target.clone(),offset=camera.position.clone().sub(target);
      frame='faceMatch';
      resize();
      updateReference(true);
      return () => {
        frame=previous;
        resize();
        updateReference();
        lookFrom(offset.clone().normalize(),target,offset.length());
      };
    },
    setFaceLandmark(site) {
      faceLandmark=site;
      if(!site && faceMarker)faceMarker.hidden=true;
    },
    zoomBy(factor) {
      const offset = camera.position.clone().sub(controls.target);
      offset.setLength(THREE.MathUtils.clamp(offset.length() * factor, controls.minDistance, controls.maxDistance));
      camera.position.copy(controls.target).add(offset);
      controls.update();
      camera.updateMatrixWorld();
    },
    renderPortrait, setSculptHandles,
    setSculptVisible(visible) {
      if(sculptOverlay)sculptOverlay.hidden=!visible;
    },
    cancelSculptDrag(){endSculptDrag(true);},
    setGrid(value) { grid.visible = !!value; },
    setTick(fn) { tick = fn; },
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      setSculptHandles([]);
      guide.dispose();
      controls.dispose();
      grid.geometry.dispose();
      grid.material.dispose();
      renderer.dispose();
    }
  };
}

