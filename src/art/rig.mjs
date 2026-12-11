export function rigDefinition(shoulders = .5) {
 const s = (shoulders-.5)*.055;
 const b = (name,parent,x,y,z=0)=>({name,parent,position:[x,y,z]});
 const bones=[b('hips',null,0,.86),b('spine','hips',0,1.02),b('chest','spine',0,1.20),b('neck','chest',0,1.36),b('head','neck',0,1.425)];
 for(const [side,sign] of [['left',1],['right',-1]]) {
  bones.push(b(side+'Shoulder','chest',sign*(.125+s),1.32),b(side+'UpperArm',side+'Shoulder',sign*(.175+s),1.32),b(side+'LowerArm',side+'UpperArm',sign*(.428+s),1.32),b(side+'Hand',side+'LowerArm',sign*(.65+s),1.32),b(side+'UpperLeg','hips',sign*.085,.84),b(side+'LowerLeg',side+'UpperLeg',sign*.09,.46),b(side+'Foot',side+'LowerLeg',sign*.09,.09,.015),b('hair'+(side==='left'?'Left':'Right'),'head',sign*.105,1.595),b('hair'+(side==='left'?'Left':'Right')+'Tip','hair'+(side==='left'?'Left':'Right'),sign*.11,1.46));
 }
 return bones;
}
