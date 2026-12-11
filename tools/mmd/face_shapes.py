"""Derive relative face targets from the source PMX vertex morphs."""
import numpy as np

TARGETS = ('blink', 'happy', 'aa', 'jawTaper', 'eyeScale', 'browTilt', 'pupilSize')
FACE_SURFACES = {'face', 'upperteeth', 'lowerteeth', 'tongue', 'mouth', 'lashes', 'sclera', 'brows', 'iris', 'pupil', 'teeth', 'eyewhite', 'eyes', 'eyeshadow'}


def face_targets(doc, surface, ids, vertex_scale):
    """Return material-local PMX deltas in the exported glTF coordinate system."""
    name = surface if isinstance(surface, str) else surface.get('en', surface.get('name', ''))
    key = ''.join(c for c in name.lower() if c.isalnum())
    if key not in FACE_SURFACES:
        return {}
    ids = np.asarray(ids, dtype=np.int64)
    xyz = np.asarray(doc['xyz'], dtype=np.float64)
    points = xyz[ids]
    result = {name: np.zeros((len(ids), 3), dtype=np.float64) for name in TARGETS}
    authored = {name: (indices, delta) for name, indices, delta in doc['morphs']}

    def add(target, source, weight=1.0):
        if source not in authored:
            return
        indices, delta = authored[source]
        lookup = {int(index): offset for index, offset in zip(indices, delta)}
        for i, index in enumerate(ids):
            if int(index) in lookup:
                result[target][i] += lookup[int(index)] * weight

    add('blink', 'まばたき')
    add('happy', '口角上げ')
    add('aa', 'あ')
    add('pupilSize', '瞳大')

    face_materials = [m for m in doc['materials'] if m.get('en', '').lower() == 'face']
    face_ids = np.unique(np.asarray(doc['faces'])[face_materials[0]['start']:face_materials[0]['end']]) if face_materials else ids
    face = xyz[face_ids]
    if len(face):
        low, high = face[:, 1].min(), face[:, 1].max()
        height = max(high - low, 1e-8)
        middle = np.median(face[:, 0])
        if key == 'face':
            influence = np.clip((low + .58 * height - points[:, 1]) / (.45 * height), 0, 1)
            result['jawTaper'][:, 0] = -(points[:, 0] - middle) * .13 * influence
        if key in {'face', 'sclera', 'iris', 'pupil', 'lashes', 'eyewhite', 'eyes', 'eyeshadow', 'brows'}:
            for side in (-1, 1):
                mask = (points[:, 0] - middle) * side > 0
                if np.any(mask):
                    # The shared face-side center keeps the eye layers moving together.
                    center = middle + side * (face[:, 0].max() - face[:, 0].min()) * .20
                    weight = np.ones(np.count_nonzero(mask))
                    if key == 'face':
                        blink_ids = authored.get('まばたき', (np.empty(0, dtype=int), None))[0]
                        lid_ids = np.intersect1d(face_ids, blink_ids)
                        lid = xyz[lid_ids]
                        if len(lid):
                            selected = points[mask]
                            distance = np.sqrt(((selected[:, None, :] - lid[None, :, :]) ** 2).sum(axis=2)).min(axis=1)
                            weight = np.clip(1 - distance / (height * .12), 0, 1)
                        else:
                            weight.fill(0)
                    result['eyeScale'][mask, 0] = (points[mask, 0] - center) * .12 * weight
        if key == 'brows':
            result['browTilt'][:, 1] = (np.abs(points[:, 0] - middle) / max(np.ptp(face[:, 0]), 1e-8) - .2) * height * .025
    for value in result.values():
        value[:, 2] *= -1
        value *= vertex_scale
    return {name: value.astype(np.float32) for name, value in result.items()}

