// Distances in millimeters from the measured Kestern nose tip and sagittal plane.
// Each field returns an offset. Sampling the same field on posed vertices also
// lets the blink and open-mouth shapes follow the edit.
const smooth = (lo, hi, x) => {
  const t = Math.max(0, Math.min(1, (x - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
};
const oval = (x, y, rx, ry) => 1 - smooth(.48, 1.6, (x / rx) ** 2 + (y / ry) ** 2);
const ridge = (x, radius) => 1 - smooth(0, radius, Math.abs(x));

// Centerline sampled between the upper and lower edges of the authored brow strip.
const browLine = [[18.3,61.5],[24.6,62.6],[32.4,62.9],[41.1,62.7],[50.9,60.7],[57.9,59.5],[64.6,57.6],[74.5,54.1]];
function browCenter(u) {
  for (let i = 1; i < browLine.length; i++) {
    const [x, y] = browLine[i], [prevX, prevY] = browLine[i - 1];
    if (u <= x) return prevY + (y - prevY) * Math.max(0, (u - prevX) / (x - prevX));
  }
  return browLine.at(-1)[1];
}

/** part is one of skin, lash, brow, cornea, iris or glint. out is reused by the caller. */
export function featureOffset(key, group, part, x, y, z, out) {
  out.set(0, 0, 0);
  const u = Math.abs(x), side = Math.sign(x);
  if (group === 'Eyes') {
    if (part === 'brow') return out;
    if (key === 'lashThickness') {
      if (part === 'lash') out.y = (y - 21) * .15;
      return out;
    }
    const pigment = part === 'iris' || part === 'glint';
    if (key === 'irisSize') {
      if (pigment) out.set((x - side * 44.1) * .15, (y - 20.7) * .15, 0);
      return out;
    }
    const du = u - 45.5, dy = y - 21;
    const w = oval(du, dy, 39, 26) * smooth(-92, -56, z) * smooth(3, 18, u);
    switch (key) {
      case 'eyeSpacing': out.set(side * 4.2, 0, -1.2); break;
      case 'eyeHeight': out.set(0, 4.5, 0); break;
      case 'eyeTilt': out.set(-side * dy * .13, du * .13, 0); break;
      case 'eyeWidth': if (!pigment) out.x = side * du * .14; break;
      case 'eyeOpening': if (!pigment) out.y = dy * .16; break;
      case 'innerCorner': if (!pigment) out.y = 3.1 * ridge(u - 23, 20); break;
    }
    return out.multiplyScalar(w);
  }
  if (group === 'Brows') {
    if (part !== 'brow') return out;
    const du = u - 45.5;
    switch (key) {
      case 'browSpacing': out.set(side * 3.5, 0, -1.3); break;
      case 'browHeight': out.set(0, 5.8, .25); break;
      case 'browLength': out.set(side * du * .14, 0, -du * .07); break;
      case 'browThickness': out.y = (y - browCenter(u)) * .60; break;
      case 'browTiltAngle': out.y = du * .15; break;
      case 'browArch': out.y = 3.4 * ridge(u - 44, 25); break;
    }
    return out;
  }
  if (part !== 'skin' || y < -73) return out;
  if (group === 'Nose') {
    const bridge = oval(x, y - 15, 13, 18) * smooth(-47, -19, z);
    const tip = oval(x, y, 14, 9.5) * smooth(-31, -11, z);
    switch (key) {
      case 'noseLength': out.y = -4.5 * oval(x, y - 2, 16, 20) * smooth(-37, -13, z); break;
      case 'bridgeWidth': out.x = x * .25 * bridge; break;
      case 'bridgeDepth': out.z = 3.6 * bridge; break;
      case 'tipWidth': out.x = x * .32 * tip; break;
      case 'tipDepth': out.z = 4.2 * tip; break;
      case 'tipAngle': out.set(0, (z + 12) * .23 * tip, -y * .23 * tip); break;
    }
  } else if (group === 'Mouth') {
    const dy = y + 31.2 + 1.6 * smooth(2, 13, u);
    const oral = oval(x, dy, 26, 13) * smooth(-58, -29, z);
    switch (key) {
      case 'mouthHeight': out.y = 3.9 * oral; break;
      case 'mouthWidth': out.x = x * .27 * oral; break;
      case 'mouthDepth': out.z = 3.2 * oral; break;
      case 'mouthCorners': out.y = 2.6 * oval(u - 12, dy, 9, 7) * oral; break;
      case 'upperLip':
      case 'lowerLip': {
        const sign = key === 'upperLip' ? 1 : -1;
        const lip = smooth(0, 2.6, sign * dy) * oval(x, dy - sign * 3.4, 15, 5.1) * smooth(-27, -18, z);
        out.set(0, sign * .75 * lip, 1.9 * lip);
        break;
      }
    }
  } else if (group === 'Cheeks') {
    // Fade before the lower rim where the skin meets the separate lash strip.
    const lowerRim = 3 + .025 * (u - 45) ** 2;
    const belowSocket = 1 - smooth(-9, -2, y - lowerRim) * smooth(13, 23, u) * (1 - smooth(71, 84, u));
    const cheek = oval(u - 67, y + 7, 28, 18) * smooth(-115, -71, z) * belowSocket;
    switch (key) {
      case 'cheekWidth': out.x = side * 4.7 * cheek; break;
      case 'cheekHeight': out.y = 4.6 * cheek; break;
      case 'cheekFullness': {
        const pad = oval(u - 49, y + 16, 27, 19) * smooth(-89, -50, z) * belowSocket;
        out.set(side * 2.2 * pad, 0, 4.1 * pad);
        break;
      }
    }
  } else {
    const jaw = oval(u - 52, y + 34, 30, 17) * smooth(-103, -58, z);
    const chin = oval(x, y + 56, 32, 15) * smooth(-82, -54, z);
    switch (key) {
      case 'jawWidth': out.x = side * 5.3 * jaw; break;
      case 'jawAngle': out.y = 4.5 * jaw; break;
      case 'chinWidth': out.x = x * .20 * chin; break;
      case 'chinLength': out.y = -4.7 * chin; break;
      case 'chinDepth': out.z = 4.2 * chin; break;
    }
  }
  return out;
}
