"""Represent measured sections as native Forma lofts, in head-local millimetres."""
import math
from pathlib import Path
import re

import numpy as np

from .geometry import path_tangents, unit


def _parts(rings):
    """A Forma loft uses parallel station planes. Split a returning guide at the bend."""
    centers = rings.mean(1)
    tangents = path_tangents(centers)
    start = 0
    while start < len(centers)-1:
        best_end = start+1
        best_axis = unit(centers[best_end]-centers[start])
        for end in range(start+1, len(centers)):
            segment = tangents[start:end+1]
            candidates = [centers[end]-centers[start], np.sum(segment, axis=0), segment[0]+segment[-1]]
            candidates = [unit(c) for c in candidates if np.linalg.norm(c) > 1e-9]
            axis = max(candidates, key=lambda a: float(np.min(segment @ a)))
            direction = np.diff(centers[start:end+1], axis=0)
            if np.min(segment @ axis) < .46 or np.min(direction @ axis) < 1e-7:
                break
            best_end, best_axis = end, axis
        yield rings[start:best_end+1], best_axis
        start = best_end


def _number(x):
    return f'{x:.6f}'.rstrip('0').rstrip('.') or '0'


def _tuple(values):
    return '('+','.join(_number(x) for x in values)+')'


def _registered_loop(points, previous, sides):
    """Give Forma's loft compatible, convex, equally spaced section loops."""
    ordered = sorted(set(map(tuple, points)))

    def chain(seq):
        result = []
        for p in seq:
            while len(result) >= 2:
                a, b = result[-2:]
                if (b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0]) > 1e-12:
                    break
                result.pop()
            result.append(p)
        return result
    hull = np.asarray(chain(ordered)[:-1]+chain(ordered[::-1])[:-1])
    if len(hull) < 3:
        raise ValueError("A Forma station collapsed. Give the guide more thickness.")
    closed = np.vstack([hull, hull[:1]])
    distance = np.r_[0, np.cumsum(np.linalg.norm(np.diff(closed, axis=0), axis=1))]
    t = np.arange(sides)*distance[-1]/sides
    loop = np.column_stack([np.interp(t, distance, closed[:, d]) for d in range(2)])
    if previous is not None:
        prior = previous-previous.mean(0)
        now = loop-loop.mean(0)
        shift = min(range(sides), key=lambda k: np.sum((np.roll(now, k, axis=0)-prior)**2))
        loop = np.roll(loop, shift, axis=0)
    # Uniform perimeter spacing can leave several cap vertices exactly collinear.
    # Round these by at most 0.22 mm so Forma 0.4's cap triangulation stays simple.
    center = loop.mean(0)
    first = loop[0]-center
    angles = math.atan2(first[1], first[0])+np.arange(sides)*2*math.pi/sides
    rounding = min(.22, np.linalg.norm(np.ptp(loop, axis=0))*.13)
    loop += rounding*np.column_stack([np.cos(angles), np.sin(angles)])
    return loop


def write_forma(filename, rings_by_name, color):
    lines = ['units("mm")']
    count = 0
    for i, (name, rings) in enumerate(rings_by_name):
        slug = re.sub(r'[^a-zA-Z0-9_]+', '_', name).strip('_')[:32] or 'lock'
        for j, (part, axis) in enumerate(_parts(rings)):
            phi = math.atan2(axis[1], axis[0])
            theta = math.acos(np.clip(axis[2], -1., 1.))
            x = np.array([math.cos(phi)*math.cos(theta), math.sin(phi)*math.cos(theta), -math.sin(theta)])
            y = np.array([-math.sin(phi), math.cos(phi), 0.])
            basis = np.column_stack([x, y, axis])
            centers = part.mean(1)
            origin = centers[0]
            local = (part-origin) @ basis * 1000
            tangents = path_tangents(centers) @ basis
            # Projecting an inclined section into the loft's plane can push
            # a wide lock beyond its original crown or fringe silhouette.
            lower = (part.min(axis=(0, 1))-origin)*1000-.25
            upper = (part.max(axis=(0, 1))-origin)*1000+.25
            sections = []
            previous = None
            sides = max(8, part.shape[1])
            for loop, tan in zip(local, tangents):
                z = loop[:, 2].mean()
                flat = loop[:, :2]-(loop[:, 2]-z)[:, None]*tan[:2]/max(.05, tan[2])
                flat = _registered_loop(flat, previous, sides)
                center = loop.mean(0)
                offsets = (flat-center[:2]) @ basis[:, :2].T
                world_center = center @ basis.T
                positive = offsets.max(0)
                negative = -offsets.min(0)
                limits = np.r_[(upper-world_center)/np.maximum(positive, 1e-9),
                               (world_center-lower)/np.maximum(negative, 1e-9)]
                flat = center[:2]+min(1., float(limits.min()))*(flat-center[:2])
                previous = flat
                sections.append('('+_number(z)+',['+','.join(_tuple(p) for p in flat)+'])')
            lines.append(f'lock_{i+1}_{slug}_{j+1} = loft(['+','.join(sections) +
                         f'],segs={sides}) | rot(0,'+_number(math.degrees(theta)) +
                         ',0) | rot(0,0,'+_number(math.degrees(phi))+') | move'+_tuple(origin*1000) +
                         ' | mat("strand",color='+_tuple(color)+',roughness=0.72)')
            count += 1
    Path(filename).write_text('\n'.join(lines)+'\n', encoding='utf8')
    return count
