"""Canonical expressions composed from the author’s native Kestern targets.

The original rig drives EyeCloseBase together with an eyelid-style target.
Returning independent arrays lets identity-fit code add per-donor correctives.
"""
import numpy as np

COMPOSITIONS = {
    'blink': ('EyeCloseBase', 'EyeCloseNeutral'),
    'happy': ('EyeCloseBase', 'EyeCloseHappy'),
    'aa': ('A',),
}


def read_delta(glb, index):
    accessor = glb.doc['accessors'][index]
    count = accessor['count']
    values = glb.read(index) if 'bufferView' in accessor else np.zeros((count, 3), dtype=np.float32)
    sparse = accessor.get('sparse')
    if sparse:
        indices = sparse['indices']
        dtype = {5121: 'u1', 5123: '<u2', 5125: '<u4'}[indices['componentType']]
        selected = np.frombuffer(glb.view(indices['bufferView']), dtype=dtype,
                                 count=sparse['count'], offset=indices.get('byteOffset', 0))
        data = sparse['values']
        replacement = np.frombuffer(glb.view(data['bufferView']), dtype='<f4',
                                    count=sparse['count'] * 3,
                                    offset=data.get('byteOffset', 0)).reshape(-1, 3)
        values[selected] = replacement
    return values


def canonical_expressions(glb, head):
    """Return semantic name -> [(position delta, normal delta), ...].

    The list follows `head['primitives']`; each float32 array is local-space,
    one VEC3 per primitive vertex. Native targets are not modified. Missing
    target channels are zero; missing named native targets are errors.
    """
    target_names = head['extras']['targetNames']
    result = {}
    for semantic, names in COMPOSITIONS.items():
        indices = [target_names.index(name) for name in names]
        parts = []
        for primitive in head['primitives']:
            count = glb.doc['accessors'][primitive['attributes']['POSITION']]['count']
            position = np.zeros((count, 3), dtype=np.float32)
            normal = np.zeros((count, 3), dtype=np.float32)
            for index in indices:
                target = primitive['targets'][index]
                if 'POSITION' in target:
                    position += read_delta(glb, target['POSITION'])
                if 'NORMAL' in target:
                    normal += read_delta(glb, target['NORMAL'])
            parts.append((position, normal))
        result[semantic] = parts
    return result

