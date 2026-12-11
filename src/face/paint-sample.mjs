import {sampleFeature,saveEyePreset} from './eye-presets.mjs';

export function openPaintSample(apply,presetMode=false) {
  const el=id=>document.getElementById('paint-sample-'+id);
  const dialog=el('dialog'), canvas=el('image'), file=el('file'), button=el('apply'), status=el('status');
  const context=canvas.getContext('2d',{willReadFrequently:true});
  let selected=null, revision=0;
  let corner=null, original=null;
  const guide='Click two opposite corners tightly around one feature.';
  el('preset').hidden=!presetMode;
  el('region').parentElement.hidden=presetMode;
  el('title').textContent=presetMode?'Sample eye preset':'Sample face paint';
  button.textContent=presetMode?'Save and apply preset':'Use color';
  el('kind').onchange=()=>{corner=null;if(original)context.putImageData(original,0,0);clear(guide);};
  function clear(message) {
    selected=null;
    button.disabled=true;
    status.textContent=message;
    status.style.removeProperty('--sample-color');
  }
  file.value='';canvas.hidden=true;clear('');
  file.onchange=async()=>{
    const input=file.files[0], request=++revision;
    corner=null;original=null;canvas.hidden=true;clear('');
    if(!input)return;
    let bitmap;
    try {
      bitmap=await createImageBitmap(input);
      if(!dialog.open||request!==revision)return;
      const scale=Math.min(1,1024/Math.max(bitmap.width,bitmap.height));
      canvas.width=Math.max(1,Math.round(bitmap.width*scale));
      canvas.height=Math.max(1,Math.round(bitmap.height*scale));
      context.drawImage(bitmap,0,0,canvas.width,canvas.height);
      canvas.hidden=false;
      if(presetMode){
        original=context.getImageData(0,0,canvas.width,canvas.height);
        el('name').value=input.name.replace(/\.[^.]+$/,'').slice(0,80);
        clear(guide);return;
      }
      clear('Click the color you want to sample.');
    } catch {
      if(dialog.open&&request===revision) clear('Could not open this picture.');
    } finally {bitmap?.close();}
  };
  canvas.onclick=event=>{
    const bounds=canvas.getBoundingClientRect();
    const x=Math.floor((event.clientX-bounds.left)*canvas.width/bounds.width);
    const y=Math.floor((event.clientY-bounds.top)*canvas.height/bounds.height);
    if(presetMode){
      context.putImageData(original,0,0);
      if(!corner){corner=[x,y];clear('Click the opposite corner.');context.fillStyle='#ff5078';context.fillRect(x-2,y-2,5,5);return;}
      const left=Math.min(x,corner[0]),top=Math.min(y,corner[1]),w=Math.abs(x-corner[0])+1,h=Math.abs(y-corner[1])+1;
      corner=null;
      if(Math.min(w,h)<3){clear('Select a larger area. '+guide);return;}
      const crop=document.createElement('canvas');
      crop.width=Math.max(1,Math.round(w*Math.min(1,384/Math.max(w,h))));
      crop.height=Math.max(1,Math.round(h*Math.min(1,384/Math.max(w,h))));
      const ctx=crop.getContext('2d');ctx.drawImage(canvas,left,top,w,h,0,0,crop.width,crop.height);
      try{selected=sampleFeature(el('kind').value,ctx.getImageData(0,0,crop.width,crop.height));}
      catch(error){clear(error.message);return;}
      context.strokeStyle='#ff5078';context.strokeRect(left,top,w,h);
      button.disabled=false;status.textContent='Selection ready. Click again to reselect.';return;
    }
    const {data}=context.getImageData(x,y,1,1);
    if(!data[3])return;
    selected='#'+[...data.subarray(0,3)].map(value=>value.toString(16).padStart(2,'0')).join('');
    status.textContent=selected.toUpperCase();
    status.style.setProperty('--sample-color',selected);
    button.disabled=false;
  };
  button.onclick=()=>{
    if(!selected)return;
    if(presetMode){
      const name=el('name').value.trim();
      if(!name){status.textContent='Enter a preset name.';el('name').focus();return;}
      const preset={name,kind:el('kind').value,...selected};
      try{saveEyePreset(preset);}catch{status.textContent='Could not save to the local preset library.';return;}
      apply(preset);dialog.close();return;
    }
    apply(el('region').value,selected);
  };
  el('close').onclick=()=>dialog.close();
  dialog.onclose=()=>{revision++;canvas.width=canvas.height=1;};
  dialog.showModal();
}
