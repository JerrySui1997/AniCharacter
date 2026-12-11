/** Pose the mapped skeleton from its neutral T-pose, leaving identity and expression weights independent. */
export function setAvatarPose(bones, skeleton, pose = 'relaxed', seconds = 0) {
  for (const bone of skeleton.bones) bone.quaternion.identity();
  for (const [side, sign] of [['left', 1], ['right', -1]]) {
    const upper = bones[side + 'UpperArm'], lower = bones[side + 'LowerArm'];
    if (pose === 'raised') {
      upper.rotation.z = sign * .96;
      lower.rotation.z = sign * .19;
    } else if (pose !== 'rest') {
      upper.rotation.z = -sign * 1.28;
      upper.rotation.y = -sign * .05;
      lower.rotation.y = -sign * .17;
    }
  }
  if (pose === 'lean') {
    bones.spine.rotation.x = .25;
    if (bones.chest) bones.chest.rotation.x = .14;
  }
  if (pose === 'turn') {
    bones.head.rotation.y = Math.sin(seconds * 1.8) * .57;
    for (const chain of ['hairLeft', 'hairRight']) {
      if (bones[chain]) bones[chain].rotation.z = Math.cos(seconds * 1.8) * .11;
    }
  }
}
