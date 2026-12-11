/** Appearance keys are shared by the inspector, project recipes and the rest-shape engine. */
export const BODY_GROUPS = {
  'Overall': { height: 'Height', build: 'Build', muscularity: 'Muscularity' },
  'Head & neck': { headSize: 'Head size', neckLength: 'Neck length', neckWidth: 'Neck width' },
  'Torso': {
    torsoLength: 'Torso length', shoulders: 'Shoulder width', shoulderSlope: 'Shoulder slope', chestWidth: 'Chest width',
    chestDepth: 'Chest depth', chestProjection: 'Chest projection', waistWidth: 'Waist width', waistDepth: 'Waist depth', belly: 'Belly fullness',
    hipWidth: 'Hip width', seat: 'Seat fullness',
  },
  'Arms & hands': {
    upperArmLength: 'Upper arm length', lowerArmLength: 'Forearm length', upperArmGirth: 'Upper arm girth',
    lowerArmGirth: 'Forearm girth', wristGirth: 'Wrist girth', handSize: 'Hand size',
  },
  'Legs & feet': {
    upperLegLength: 'Thigh length', lowerLegLength: 'Shin length', upperLegGirth: 'Thigh girth',
    lowerLegGirth: 'Calf girth', ankleGirth: 'Ankle girth', footSize: 'Foot size', footLength: 'Foot length', footWidth: 'Foot width',
  },
};

export const BODY_DEFAULTS = Object.freeze(Object.fromEntries(
  Object.values(BODY_GROUPS).flatMap(group => Object.keys(group).map(key => [key, .5]))
));

export const FIT_POINTS = {
  neck: 'Base of neck', head: 'Base of skull',
  leftUpperArm: 'Left shoulder', leftLowerArm: 'Left elbow', leftHand: 'Left wrist',
  rightUpperArm: 'Right shoulder', rightLowerArm: 'Right elbow', rightHand: 'Right wrist',
  leftUpperLeg: 'Left hip', leftLowerLeg: 'Left knee', leftFoot: 'Left ankle',
  rightUpperLeg: 'Right hip', rightLowerLeg: 'Right knee', rightFoot: 'Right ankle',
};

export const BODY_PRESETS = { 'Standard Body': {} };
