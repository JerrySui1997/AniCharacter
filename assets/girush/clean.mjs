import fs from 'node:fs';
let file='assets/girush/neutral.glb', b=fs.readFileSync(file), len=b.readUInt32LE(12), j=JSON.parse(b.subarray(20,20+len)), bin=Buffer.from(b.subarray(28+len));
const boneMap={Sacrum:'hips',Spine1:'spine',Spine3:'chest','Spine3.002':'neck',head:'head'};
for (const [side, suffix] of [['left','L'], ['right','R']]) {
  for (const [oldName, role] of [['Humerus','UpperArm'], ['LowerArm','LowerArm'], ['hand001','Hand'], ['Femur','UpperLeg'], ['Tibia','LowerLeg'], ['Foot','Foot']]) boneMap[oldName+"."+suffix]=side+role;
}
for (const node of j.nodes) if (boneMap[node.name]) { node.extras={...node.extras,originalName:node.name}; node.name=boneMap[node.name]; }
let parent=j.nodes.find(n=>n.name==='Armature'); let moving=parent.children.filter(i=>j.nodes[i].skin!==undefined); parent.children=parent.children.filter(i=>!moving.includes(i));j.scenes[j.scene??0].nodes.push(...moving);
for(let im of j.images){let v=j.bufferViews[im.bufferView],start=v.byteOffset??0, data=bin.subarray(start,start+v.byteLength); if(data.toString('hex',0,8)!=='89504e470d0a1a0a')continue;let parts=[data.subarray(0,8)],p=8;while(p<data.length){let n=data.readUInt32BE(p),type=data.toString('ascii',p+4,p+8),chunk=data.subarray(p,p+12+n);if(['IHDR','PLTE','IDAT','IEND','tRNS'].includes(type))parts.push(chunk);p+=12+n;}let clean=Buffer.concat(parts);clean.copy(bin,start);v.byteLength=clean.length;}
let js=Buffer.from(JSON.stringify(j));let pad=(4-js.length%4)%4;let size=12+8+js.length+pad+8+bin.length;let out=Buffer.alloc(size);out.writeUInt32LE(0x46546c67,0);out.writeUInt32LE(2,4);out.writeUInt32LE(size,8);out.writeUInt32LE(js.length+pad,12);out.write('JSON',16);js.copy(out,20);out.fill(32,20+js.length,20+js.length+pad);let pos=20+js.length+pad;out.writeUInt32LE(bin.length,pos);out.write('BIN\0',pos+4);bin.copy(out,pos+8);fs.writeFileSync(file,out);


