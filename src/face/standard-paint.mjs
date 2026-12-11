import { Color, DataTexture, Float32BufferAttribute, LinearFilter, SRGBColorSpace } from 'three';
import { hasEyePaint, paintDefaults } from './paint-controls.mjs';
import { makeEyePixels } from './eye-paint.mjs';
import { complexionTint, makeFacePixels } from './complexion.mjs';

const clamp=value=>Math.min(1,Math.max(0,value));
const falloff=value=>{
  const t=clamp(1-value);
  return t*t*(3-2*t);
};

function skinMasks(face) {
  const position=face.geometry.attributes.position;
  const unit=138.17276/(position.getX(53)-position.getX(699));
  const [ox,oy,oz]=[position.getX(153),position.getY(153),position.getZ(153)];
  return Array.from({length:position.count},(_,index)=>{
    const x=(position.getX(index)-ox)*unit, y=(position.getY(index)-oy)*unit, z=(position.getZ(index)-oz)*unit;
    return [
      falloff(((Math.abs(x)-49)/29)**2+((y+12)/19)**2+((z+50)/28)**2),
      falloff((x/19)**4+((y+32)/7)**2+((z+19)/12)**2),
    ];
  });
}

/** Apply non-destructive paint to one standard avatar and retain source assets for reset. */
export function bindFacePaint(meshes,faceNode,bodySkin) {
  const head=new Map([...meshes.keys()].filter(mesh=>mesh.userData.sourceNode===faceNode)
    .map(mesh=>[mesh.material.name,mesh]));
  const face=head.get('Face'), iris=head.get('Eyes'), brows=head.get('EyeBrows');
  const glints=head.get('EyesHighlights'), whites=head.get('EyeTr');
  if (!face || !iris || !brows || !glints || !whites) return null;
  const browMotion=brows.geometry.morphAttributes.position[brows.userData.sourceTargetNames.indexOf('BrowsPositionZ')];
  if (!browMotion) return null;
  const sources=new Map([...head.values(),...(bodySkin?[bodySkin]:[])].map(mesh=>[mesh,{
    material:mesh.material, color:mesh.geometry.attributes.color, painted:mesh.material.clone(),
  }]));
  const touched=new Set();
  let masks, previous, eyeKey, texture, complexionKey, complexionTexture;
  const complexionSource=face.material.map?.image;
  function raster(pixels,size) {
    const map=new DataTexture(pixels,size,size);
    map.colorSpace=SRGBColorSpace;map.magFilter=LinearFilter;map.minFilter=LinearFilter;
    map.needsUpdate=true;
    return map;
  }
  function material(mesh) {
    const source=sources.get(mesh);
    mesh.material=source.painted;touched.add(mesh);
    return mesh.material;
  }
  function colorVertices(mesh,transform) {
    const source=sources.get(mesh), original=source.color, count=mesh.geometry.attributes.position.count;
    const size=original?.itemSize??3, values=new Float32Array(count*size);
    const rgb=new Color();
    for(let i=0;i<count;i++) {
      rgb.setRGB(original?.getX(i)??1,original?.getY(i)??1,original?.getZ(i)??1);
      transform(rgb,i).toArray(values,i*size);
      if(size===4)values[i*size+3]=original.getW(i);
    }
    mesh.geometry.setAttribute('color',new Float32BufferAttribute(values,size));
    material(mesh).vertexColors=true;
  }
  return {
    touched,
    get values(){return previous??{};},
    bakeComplexion(size) {
      return complexionSource&&(previous.skinTone||previous.scleraColor)
        ?makeFacePixels(complexionSource,previous,size):null;
    },
    set(values) {
      if(values===previous)return;
      for(const mesh of touched) {
        const source=sources.get(mesh);
        mesh.material=source.material;
        if(source.color) mesh.geometry.setAttribute('color',source.color);
        else mesh.geometry.deleteAttribute('color');
      }
      touched.clear();previous=values;
      const paint={...paintDefaults,...values};
      if(values.skinTone||values.cheekAmount||values.lipAmount) {
        const tint=complexionTint(paint.skinTone);
        const cheek=new Color(paint.cheekColor), lip=new Color(paint.lipColor);
        if(values.cheekAmount||values.lipAmount) {
          masks??=skinMasks(face);
          colorVertices(face,(rgb,index)=>rgb.lerp(cheek,paint.cheekAmount*masks[index][0]*.68)
            .lerp(lip,paint.lipAmount*masks[index][1]*.8));
        }
        if (values.skinTone) {
          for(const mesh of [!complexionSource&&face,bodySkin].filter(Boolean)) {
            const rgb=material(mesh).color.copy(sources.get(mesh).material.color).multiply(tint);
            rgb.setRGB(clamp(rgb.r),clamp(rgb.g),clamp(rgb.b));
          }
        }
      }
      if(complexionSource&&(values.skinTone||values.scleraColor)) {
        const key=paint.skinTone+':'+(values.scleraColor??'');
        if(key!==complexionKey) {
          complexionTexture?.dispose();
          const size=768;
          complexionTexture=raster(makeFacePixels(complexionSource,values,size),size);
          complexionKey=key;
        }
        const skin=material(face);
        skin.map=complexionTexture;skin.needsUpdate=true;
      }
      if(values.browColor||values.lashColor) {
        const brow=new Color(values.browColor??'#000000'), lash=new Color(values.lashColor??'#000000');
        colorVertices(brows,(rgb,index)=>{
          const isBrow=Math.hypot(browMotion.getX(index),browMotion.getY(index),browMotion.getZ(index))>1e-6;
          return rgb.multiply(isBrow?brow:lash);
        });
        material(brows).color.setRGB(1,1,1);
      }
      if(values.scleraColor)material(whites).color.set(paint.scleraColor);
      if(hasEyePaint(values)) {
        const key=JSON.stringify(Object.entries(paint).filter(([key])=>/^(iris|pupil|rim|catchlight)/.test(key)));
        if(eyeKey!==key) {
          texture?.dispose();
          const size=paint.irisArtwork?512:192;
          texture=raster(makeEyePixels(paint,size),size);eyeKey=key;
        }
        const ink=material(iris);
        ink.map=texture;ink.alphaTest=.5;ink.needsUpdate=true;
        const glint=material(glints);
        glint.alphaTest=.5;glint.opacity=0;glint.needsUpdate=true;
      }
    },
    dispose() {
      texture?.dispose();
      complexionTexture?.dispose();
      for(const {painted} of sources.values())painted.dispose();
    },
  };
}
