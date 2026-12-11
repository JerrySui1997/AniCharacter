"""Trace selected mesh islands into editable guides and loft new hair geometry.

Coordinates are right-handed Blender space, Z up, in metres. The section side
vector describes strand roll independently of the shape of the centreline.
"""
import heapq
import math

import numpy as np


EPS = 1e-10


def unit(value, fallback=None):
    length = np.linalg.norm(value)
    if length > EPS:
        return value / length
    if fallback is None:
        raise ValueError("Coincident guide points have no direction")
    return np.asarray(fallback, dtype=float)


def path_tangents(points):
    segments = np.diff(points, axis=0)
    lengths = np.linalg.norm(segments, axis=1)
    if np.any(lengths <= EPS):
        raise ValueError("Remove coincident guide points")
    directions = segments / lengths[:, None]
    return np.stack([directions[0], *[unit(a+b, b) for a, b in zip(directions, directions[1:])], directions[-1]])


def perpendicular(tangent, preferred):
    projected = preferred - np.dot(preferred, tangent) * tangent
    if np.linalg.norm(projected) < EPS:
        axis = np.eye(3)[np.argmin(np.abs(tangent))]
        projected = axis - np.dot(axis, tangent)*tangent
    return unit(projected)


def transported_axes(tangents, initial):
    side = perpendicular(tangents[0], np.asarray(initial))
    sides = [side]
    for before, after in zip(tangents, tangents[1:]):
        cross = np.cross(before, after)
        cosine = np.clip(np.dot(before, after), -1, 1)
        if cosine > -0.99999:
            side = side + np.cross(cross, side) + np.cross(cross, np.cross(cross, side))/(1+cosine)
        side = perpendicular(after, side)
        sides.append(side)
    return np.stack(sides)


def mesh_islands(vertices, triangles, corner_uv=None, *, face_ids=False):
    """Follow shared full edges, optionally stopping a guide wherever the UV chart splits."""
    vertices = np.asarray(vertices, dtype=float)
    triangles = np.asarray(triangles, dtype=np.int64)
    if not len(vertices) or not (len(triangles) and np.isfinite(vertices).all()):
        raise ValueError("Select a finite triangle surface")
    corners = vertices[triangles].reshape(-1, 3)
    keys = np.round(corners, 7)
    if corner_uv is not None:
        keys = np.column_stack([keys, np.round(corner_uv.reshape(-1, 2), 6)])
    _, first, remap = np.unique(keys, axis=0, return_index=True, return_inverse=True)
    points = corners[first]
    uv = corner_uv.reshape(-1, 2)[first] if corner_uv is not None else None
    faces = remap.reshape(-1, 3)
    keep = (faces[:, 0] != faces[:, 1]) & (faces[:, 1] != faces[:, 2]) & (faces[:, 0] != faces[:, 2])
    original_ids = np.flatnonzero(keep)
    faces = faces[keep]
    parent = list(range(len(faces)))

    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    owners = {}
    for index, (a, b, c) in enumerate(faces):
        for edge in ((a, b), (b, c), (c, a)):
            ordered = tuple(sorted(edge))
            owners.setdefault(ordered, []).append(index)
    for adjacent in owners.values():
        if len(adjacent) == 2:
            a, b = adjacent
            parent[root(b)] = root(a)
    groups = {}
    for index in range(len(faces)):
        groups.setdefault(root(index), []).append(index)
    islands = []
    for group_faces in groups.values():
        subset = faces[group_faces]
        used, local = np.unique(subset.ravel(), return_inverse=True)
        entry = (points[used], local.reshape((-1, 3)), uv[used] if uv is not None else None)
        islands.append(entry + (original_ids[group_faces],) if face_ids else entry)
    return islands


def distances(start, edges):
    dist = np.full(len(edges), np.inf)
    dist[start] = 0
    queue = [(0., start)]
    while queue:
        cost, index = heapq.heappop(queue)
        if cost > dist[index]:
            continue
        for neighbor, weight in edges[index]:
            proposed = cost + weight
            if proposed < dist[neighbor]:
                dist[neighbor] = proposed
                heapq.heappush(queue, (proposed, neighbor))
    return dist


def trace_island(vertices, triangles, stations=11, scalp=None, uv=None, flow="AUTO"):
    # The difference of two geodesic distance fields follows bent locks better
    # than horizontal cuts, including locks that turn back upward at the tip.
    edge_ids = np.unique(np.sort(triangles[:, [0, 1, 1, 2, 2, 0]].reshape((-1, 2)), axis=1), axis=0)
    edges = [[] for _ in vertices]
    vectors = vertices[edge_ids[:, 1]] - vertices[edge_ids[:, 0]]
    for (a, b), length in zip(edge_ids, np.linalg.norm(vectors, axis=1)):
        edges[a].append((b, length))
        edges[b].append((a, length))
    start = int(vertices[:, 2].argmax())
    end = int(np.argmax(distances(start, edges)))
    de = distances(end, edges)
    start = int(np.argmax(de))
    ds = distances(start, edges)
    if scalp is not None:
        reverse = np.linalg.norm(vertices[start]-scalp) > np.linalg.norm(vertices[end]-scalp)
    else:
        reverse = vertices[start, 2] < vertices[end, 2]
    if reverse:
        start, end, ds, de = end, start, de, ds
    span = ds[end]
    if span < .001:
        raise ValueError("Island shorter than 1 mm")
    parameter = .5 + .5*(ds-de)/span

    def sections(values):
        lo, hi = values[edge_ids[:, 0]], values[edge_ids[:, 1]]
        samples = []
        for level in np.linspace(.001, .999, stations):
            hit = (np.minimum(lo, hi) < level) & (np.maximum(lo, hi) >= level)
            if not hit.any():
                raise ValueError("Could not trace a connected cross-section")
            t = (level-lo[hit])/(hi[hit]-lo[hit])
            samples.append(vertices[edge_ids[hit, 0]]+vectors[hit]*t[:, None])
        return samples
    samples = sections(parameter)
    axis_used = "GEODESIC"
    if uv is not None and flow != "GEODESIC":
        candidates = []
        for axis, key in enumerate(("U", "V")):
            extent = np.ptp(uv[:, axis])
            if extent < 1e-7 or flow not in ("AUTO", key):
                continue
            bands = sections((uv[:, axis]-uv[:, axis].min())/extent)
            ctr = np.array([s.mean(0) for s in bands])
            spreads = np.array([np.linalg.norm(np.ptp(s, axis=0)) for s in bands])
            travel = np.linalg.norm(np.diff(ctr, axis=0), axis=1)
            # A useful flow coordinate crosses the narrow axis. Penalize UVs
            # which jump between separated branches or collapse most stations.
            score = np.linalg.norm(ctr[-1]-ctr[0])/(np.mean(spreads)+.00001)
            score *= np.mean(travel)/(np.max(travel)+.00001)
            candidates.append((score, key, bands))
        if candidates:
            score, key, bands = max(candidates, key=lambda item: item[0])
            if score > .46 or flow in ("U", "V"):
                first, last = bands[0].mean(0), bands[-1].mean(0)
                flip = (np.linalg.norm(first-scalp) > np.linalg.norm(last-scalp)
                        if scalp is not None else first[2] < last[2])
                samples = bands[::-1] if flip else bands
                axis_used = key
    centers = np.stack([np.mean(cloud, axis=0) for cloud in samples])
    for _ in range(2):
        # Center of section extents is largely independent of tessellation density.
        tangents = path_tangents(centers)
        sides, sizes, adjusted, bends = [], [], [], []
        for center, tangent, cloud in zip(centers, tangents, samples):
            relative = cloud - center
            plane = relative - (relative @ tangent)[:, None]*tangent
            eig, axes = np.linalg.eigh(plane.T @ plane)
            side = perpendicular(tangent, axes[:, -1])
            if sides and np.dot(side, sides[-1]) < 0:
                side = -side
            normal = np.cross(tangent, side)
            u, v = plane @ side, plane @ normal
            width = max((u.max()-u.min())/2, .00010)
            mid_u = (u.min()+u.max())/2
            mid_v = (v.min()+v.max())/2
            bend = 0.
            # A chart can run over a domed scalp or cup inward at a bang.
            # Capture the centre rail relative to its two edges. A symmetric
            # tube with two opposing surfaces averages to zero curvature.
            norm_u = np.clip((u-mid_u)/width, -1, 1)
            station_u = []
            station_v = []
            for x in np.linspace(-1, 1, 7):
                vals = v[np.abs(norm_u-x) < .20]
                if len(vals):
                    station_u.append(x*x)
                    station_v.append((vals.max()+vals.min())*.5)
            if len(station_u) >= 5 and np.ptp(station_u) > .7:
                fitted = np.linalg.lstsq(np.column_stack(
                    (np.ones(len(station_u)), station_u)), station_v, rcond=None)[0]
                bend = np.clip(fitted[1], -width*.85, width*.85)
                mid_v = np.mean(np.asarray(station_v)-bend*np.asarray(station_u))
            residual = v-mid_v-bend*norm_u**2
            depth = max((residual.max()-residual.min())/2, min(.0012, width*.10))
            mid_v += (residual.max()+residual.min())*.5
            sides.append(side)
            sizes.append((width, depth))
            bends.append(bend)
            adjusted.append(center + side*mid_u + normal*mid_v)
        centers = np.stack(adjusted)
    sizes = np.asarray(sizes)
    # Recover authored terminal points while keeping a finite, closed tip ring.
    if axis_used == "GEODESIC":
        centers[0], centers[-1] = vertices[start], vertices[end]
        sizes[0] = np.maximum(np.minimum(sizes[0], sizes[1]*.55), .00010)
        sizes[-1] = np.maximum(np.minimum(sizes[-1], sizes[-2]*.45), .00010)
    tangents = path_tangents(centers)
    frames = transported_axes(tangents, sides[0])
    rolls = []
    for i, (tangent, frame, measured) in enumerate(zip(tangents, frames, sides)):
        measured = perpendicular(tangent, measured)
        angle = math.atan2(np.dot(measured, np.cross(tangent, frame)), np.dot(measured, frame))
        # Axes derived from a covariance matrix are unoriented lines.
        if rolls:
            angle += round((rolls[-1]-angle)/math.pi)*math.pi
        if np.dot(measured, frame*math.cos(angle)+np.cross(tangent, frame)*math.sin(angle)) < 0:
            bends[i] *= -1
        rolls.append(angle)
    return {"points": centers, "width": sizes[:, 0], "depth": sizes[:, 1],
            "roll": np.asarray(rolls), "side": frames[0], "flow": axis_used, "bend": np.asarray(bends)}


def resample(points, values, steps, rounded_tip=0.):
    """Cubic Hermite centerline with arc-length stations for widths, roll and UV."""
    lengths = np.r_[0, np.cumsum(np.linalg.norm(np.diff(points, axis=0), axis=1))]
    if np.min(np.diff(lengths)) <= EPS:
        raise ValueError("Remove coincident guide points")
    t = lengths/lengths[-1]
    smooth = path_tangents(points)
    dense_t = np.linspace(0, 1, max(40, len(points)*8, steps*3))
    idx = np.clip(np.searchsorted(t, dense_t, side="right")-1, 0, len(t)-2)
    frac = ((dense_t-t[idx])/(t[idx+1]-t[idx]))[:, None]
    h = (lengths[idx+1]-lengths[idx])[:, None]
    f2, f3 = frac*frac, frac*frac*frac
    dense = ((2*f3-3*f2+1)*points[idx] + (f3-2*f2+frac)*h*smooth[idx] +
             (-2*f3+3*f2)*points[idx+1] + (f3-f2)*h*smooth[idx+1])
    arc = np.r_[0., np.cumsum(np.linalg.norm(np.diff(dense, axis=0), axis=1))]
    if rounded_tip:
        cap = min(rounded_tip, arc[-1]*.08)
        samples = np.r_[np.linspace(0, arc[-1]-cap, steps-2),
                        arc[-1]-.50*cap, arc[-1]-.18*cap, arc[-1]]
    else:
        samples = np.linspace(0, arc[-1], steps+1)
    new_t = np.interp(samples, arc, dense_t)
    path = np.column_stack([np.interp(samples, arc, dense[:, d]) for d in range(3)])
    return path, np.column_stack([np.interp(new_t, t, col) for col in values.T]), samples/arc[-1]


def segment_budget(guides, maximum, spacing, sides, budget):
    """Spend extra rings on longer, wider and more sharply curved locks."""
    desired = []
    importance = []
    for guide in guides:
        points = np.asarray(guide['points'])
        tangent = path_tangents(points)
        length = np.sum(np.linalg.norm(np.diff(points, axis=0), axis=1))
        turns = np.arccos(np.clip(np.sum(tangent[:-1]*tangent[1:], axis=1), -1, 1)).sum()
        desired.append(min(maximum, max(3, math.ceil(length/spacing))) if spacing > 0 else maximum)
        importance.append(length*(1.+turns)*math.sqrt(max(.001, np.mean(guide['width']))))
    if not budget:
        return desired
    ring_cost = 2*sides
    caps = 2*(sides-2)*len(guides)
    available = (budget-caps)//ring_cost
    minimum = 3*len(guides)
    if available < minimum:
        raise ValueError(
            f"This guide set needs at least {minimum*ring_cost+caps:,} triangles at {sides} section sides")
    if available >= sum(desired):
        return desired
    counts = [3]*len(guides)
    queue = [(-importance[i]/12, i) for i in range(len(guides)) if desired[i] > 3]
    heapq.heapify(queue)
    for _ in range(available-minimum):
        _, i = heapq.heappop(queue)
        counts[i] += 1
        if counts[i] < desired[i]:
            heapq.heappush(queue, (-importance[i]/(counts[i]*(counts[i]+1)), i))
    return counts


def make_rings(guide, *, steps=22, sides=8, width_scale=1, depth_scale=1,
               twist=0., tip_taper=0., profile="LENS", spacing=.018):
    points = np.asarray(guide["points"], float)
    sizes = np.column_stack([guide["width"], guide["depth"], guide["roll"],
                            guide.get("bend", np.zeros(len(points)))])
    if len(points) < 2 or not np.isfinite(points).all() or not np.isfinite(sizes).all():
        raise ValueError("A guide needs at least two finite stations")
    if np.any(sizes[:, :2] <= 0) or min(width_scale, depth_scale) <= 0:
        raise ValueError("Width and thickness must be positive")
    arc_length = float(np.sum(np.linalg.norm(np.diff(points, axis=0), axis=1)))
    # Short patches need fewer length segments than waist-length tails.
    resolution = min(steps, max(3, math.ceil(arc_length/spacing))) if spacing > 0 else steps
    style = guide.get('authored')
    rounded_tip = style.get('tip_roundness', 0.) * .001 if style and resolution >= 7 else 0.
    path, data, t = resample(points, sizes, resolution, rounded_tip)
    tangents = path_tangents(path)
    initial = transported_axes(tangents, guide["side"])
    roll = data[:, 2] + math.radians(twist) * t
    if style:
        roll += np.radians((1 - t) * style['root_roll'] + t * style['tip_roll'])
    angle = roll[:, None]
    across = initial*np.cos(angle) + np.cross(tangents, initial)*np.sin(angle)
    up = np.cross(tangents, across)
    taper = 1 - min(.98, max(0, tip_taper))*t**2
    a = np.arange(sides)*(2*math.pi/sides)
    x, y = np.cos(a), np.sin(a)
    if style:
        from .strand import section_coordinates
        profile_t = t
        cap_scale = 1.
        if rounded_tip:
            start = t[-4]
            profile_t = np.minimum(t / start, 1.)
            progress = np.maximum(0., (t-start) / (1.-start))
            cap_scale = np.sqrt(np.maximum(.04, 1-progress**2))
        distance, lift = section_coordinates(style, profile_t, x, y)
        radius_scale = data[:, 0] / guide['reference_width'] * taper
        radius_scale *= cap_scale
        return (path[:, None, :] +
                across[:, None, :] * (distance * (width_scale * radius_scale)[:, None])[:, :, None] +
                up[:, None, :] * (lift * (depth_scale * radius_scale)[:, None])[:, :, None]), t
    radius = data[:, 0]*width_scale*taper
    thick = data[:, 1]*depth_scale*taper
    if profile == "RIDGE":
        y = np.sign(y)*(1-np.abs(x))
    elif profile == "LENS":
        y = y*(1-.48*np.abs(x))
    elif profile != "OVAL":
        raise ValueError("Unknown strand profile")
    height = thick[:, None]*y[None, :] + (data[:, 3]*width_scale*taper)[:, None]*x[None, :]**2
    rings = (path[:, None, :] + across[:, None, :]*(radius[:, None]*x[None, :])[:, :, None] +
             up[:, None, :]*height[:, :, None])
    return rings, t


def ring_topology(rows, sides):
    faces = [tuple(reversed(range(sides)))]
    uvs = [[(.5+.48*math.cos(2*math.pi*j/sides), .5+.48*math.sin(2*math.pi*j/sides))
            for j in reversed(range(sides))]]
    for i in range(rows-1):
        for j in range(sides):
            k = (j+1) % sides
            faces.append((i*sides+j, i*sides+k, (i+1)*sides+k, (i+1)*sides+j))
            uvs.append([(j/sides, i/(rows-1)), ((j+1)/sides, i/(rows-1)),
                        ((j+1)/sides, (i+1)/(rows-1)), (j/sides, (i+1)/(rows-1))])
    faces.append(tuple(range((rows-1)*sides, rows*sides)))
    uvs.append([(.5+.48*math.cos(2*math.pi*j/sides), .5+.48*math.sin(2*math.pi*j/sides))
                for j in range(sides)])
    return faces, uvs
