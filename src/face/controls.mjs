export const FACE_GROUPS = {
  Eyes: {
    eyeSpacing: 'Eye spacing', eyeHeight: 'Eye height', eyeWidth: 'Eye width',
    lashThickness: 'Lash thickness', eyeOpening: 'Eyelid opening', eyeTilt: 'Eye tilt', innerCorner: 'Inner corner height', irisSize: 'Iris diameter',
  },
  Brows: {
    browSpacing: 'Brow spacing', browHeight: 'Brow height', browLength: 'Brow length',
    browThickness: 'Brow thickness', browTiltAngle: 'Brow tilt', browArch: 'Brow arch',
  },
  Nose: {
    noseLength: 'Nose length', bridgeWidth: 'Bridge width', bridgeDepth: 'Bridge projection',
    tipWidth: 'Nose tip width', tipDepth: 'Nose tip projection', tipAngle: 'Nose tip angle',
  },
  Mouth: {
    mouthHeight: 'Mouth height', mouthWidth: 'Mouth width', mouthDepth: 'Mouth projection',
    mouthCorners: 'Mouth corner height', upperLip: 'Upper lip fullness', lowerLip: 'Lower lip fullness',
  },
  Cheeks: { cheekWidth: 'Cheekbone width', cheekHeight: 'Cheekbone height', cheekFullness: 'Cheek fullness' },
  'Jaw and chin': {
    jawWidth: 'Jaw width', jawAngle: 'Jaw angle height', chinWidth: 'Chin width',
    chinLength: 'Chin length', chinDepth: 'Chin projection',
  },
};

const knownFeatures = new Set(Object.values(FACE_GROUPS).flatMap(group => Object.keys(group)));
export const pairedFaceFeatures = new Set([
  ...Object.keys(FACE_GROUPS.Eyes), ...Object.keys(FACE_GROUPS.Brows), ...Object.keys(FACE_GROUPS.Cheeks),
  'mouthWidth', 'mouthCorners', 'jawWidth', 'jawAngle',
]);

/** Independent, signed offsets from the selected identity blend. Missing keys are neutral. */
export function readFaceFeatures(values = {}) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('Facial features must be an object.');
  const result = {};
  for (const [key, amount] of Object.entries(values)) {
    if (!knownFeatures.has(key) || !Number.isFinite(amount) || Math.abs(amount) > 1) {
      throw new Error('Invalid facial feature or amount.');
    }
    if (amount !== 0) result[key] = amount;
  }
  return result;
}

export function readFaceAsymmetry(values = {}, features = {}) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('Facial asymmetry must be an object.');
  const result = {};
  for (const [key, amount] of Object.entries(values)) {
    const limit = 1 - Math.abs(features[key] ?? 0);
    if (!pairedFaceFeatures.has(key) || !Number.isFinite(amount) || Math.abs(amount) > limit + 1e-7) {
      throw new Error('Invalid facial asymmetry or side outside the feature range.');
    }
    const bounded=Math.max(-limit,Math.min(limit,amount));
    if (bounded !== 0) result[key] = bounded;
  }
  return result;
}
