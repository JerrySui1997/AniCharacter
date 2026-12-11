"""Boundary-constrained triangular remeshing for broad or branching hair surfaces."""
import numpy as np


def _edges(faces):
    pairs = faces[:, [0, 1, 1, 2, 2, 0]].reshape(-1, 2)
    edges, inverse, counts = np.unique(np.sort(pairs, axis=1), axis=0,
                                       return_inverse=True, return_counts=True)
    return pairs, edges, inverse.ravel(), counts


def _unit_rows(v):
    return v / np.maximum(1e-16, np.linalg.norm(v, axis=1, keepdims=True))


def _refine(points, faces):
    """Insert face centres and rotate an interior diagonal only within its surface envelope."""
    triangles = points[faces]
    centers = triangles.mean(axis=1)
    raw = np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])
    normals = _unit_rows(raw)
    pairs, edges, inverse, counts = _edges(faces)
    order = np.argsort(inverse, kind='stable')
    starts = np.r_[0, np.cumsum(counts)[:-1]]
    vertices = np.concatenate([points, centers])
    new = np.column_stack([pairs, len(points) + np.repeat(np.arange(len(faces)), 3)])
    for eid in np.flatnonzero(counts == 2):
        left, right = order[starts[eid]:starts[eid] + 2]
        a, b = pairs[left]
        f, g = left // 3, right // 3
        if pairs[right, 0] != b or normals[f] @ normals[g] < .94:
            continue
        c, d = centers[f], centers[g]
        ref = normals[f] + normals[g]
        if np.cross(c - points[b], d - points[b]) @ ref <= 1e-15:
            continue
        if np.cross(points[a] - c, d - c) @ ref <= 1e-15:
            continue
        # Across a curved ridge even a legal flip may bridge a visible valley.
        if max(abs((c - d) @ normals[f]), abs((d - c) @ normals[g])) > .0015:
            continue
        new[left] = (b, f + len(points), g + len(points))
        new[right] = (f + len(points), a, g + len(points))
    return vertices, new


def _reduce(points, faces, limit):
    """Collapse independent edges by plane error. Keep every outline vertex fixed."""
    while len(faces) > limit:
        triangles = points[faces]
        face_vectors = np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])
        normals = _unit_rows(face_vectors)
        plane = np.column_stack([normals, -np.sum(normals * triangles[:, 0], axis=1)])
        q = plane[:, :, None] * plane[:, None, :]
        quadrics = np.zeros((len(points), 4, 4))
        for corner in faces.T:
            np.add.at(quadrics, corner, q)
        _, edges, _, counts = _edges(faces)
        pinned = np.zeros(len(points), bool)
        pinned[edges[counts != 2].ravel()] = True
        incident = [set() for _ in points]
        near = [set() for _ in points]
        for i, (a, b, c) in enumerate(faces):
            for v, x, y in ((a, b, c), (b, c, a), (c, a, b)):
                incident[v].add(i)
                near[v].update((x, y))
        a, b = edges.T
        costs = []
        qe = quadrics[a] + quadrics[b]
        for candidates in (points[a], points[b], (points[a] + points[b]) * .5):
            h = np.column_stack([candidates, np.ones(len(candidates))])
            costs.append(np.einsum('ij,ijk,ik->i', h, qe, h))
        costs = np.maximum(costs, 0.)
        costs[0, pinned[b]] = np.inf
        costs[1, pinned[a]] = np.inf
        costs[2, pinned[a] | pinned[b]] = np.inf
        choice = np.argmin(costs, axis=0)
        least = costs[choice, np.arange(len(edges))]
        # The length term resolves coplanar ties in favor of removing short edges.
        priority = least + 1e-3 * np.sum((points[a] - points[b])**2, axis=1)
        root = np.arange(len(points))
        busy = set()
        removed = 0
        for k in np.argsort(priority, kind='stable'):
            if not np.isfinite(priority[k]):
                break
            u, v = edges[k]
            neighborhood = near[u] | near[v]
            if u in busy or v in busy or counts[k] != 2 or len(near[u] & near[v]) != 2:
                continue
            proposal = (points[u], points[v], (points[u] + points[v]) * .5)[choice[k]]
            remaining = np.fromiter(incident[u] ^ incident[v], dtype=int)
            if len(remaining):
                ids = faces[remaining]
                opposite = [tuple(sorted(x for x in face if x != u and x != v)) for face in ids]
                if len(set(opposite)) != len(opposite):
                    continue
                test = points[ids].copy()
                test[(ids == u) | (ids == v)] = proposal
                n = np.cross(test[:, 1] - test[:, 0], test[:, 2] - test[:, 0])
                if np.any(np.sum(n * normals[remaining], axis=1) <= 1e-15):
                    continue
            points[u] = proposal
            root[v] = u
            busy.update(neighborhood)
            removed += 2
            if len(faces) - removed <= limit:
                break
        if not removed:
            raise ValueError(f"Preserving the guide borders requires at least {len(faces)} faces on this patch")
        faces = root[faces]
        faces = faces[(faces[:, 0] != faces[:, 1]) & (faces[:, 1] != faces[:, 2]) & (faces[:, 0] != faces[:, 2])]
    used, remap = np.unique(faces, return_inverse=True)
    return points[used], remap.reshape(-1, 3)


def retessellate(points, faces, budget):
    points, faces = np.asarray(points, float), np.asarray(faces, int)
    if not len(faces) or not np.isfinite(points).all() or budget < 1:
        raise ValueError("A fitted surface needs finite vertices, faces and a positive budget")
    # One complete pass replaces the input triangulation, including on very small tips.
    points, faces = _refine(points, faces)
    if budget >= 3 * len(faces):
        points, faces = _refine(points, faces)
    return _reduce(points, faces, budget)


def stitch_panels(panels):
    """Keep the two sides of an original UV seam together through guide edits."""
    boundaries = {}
    for part, (source, rest, _, faces, _) in enumerate(panels):
        pairs, _, inverse, counts = _edges(faces)
        keys = [tuple(p) for p in np.rint(rest * 1e7).astype(np.int64)]
        for a, b in pairs[counts[inverse] == 1]:
            p, q = keys[a], keys[b]
            if p == q:
                continue
            group = (source, min(p, q), max(p, q))
            boundaries.setdefault(group, []).append((part, a, b, p < q))
    parent = {}

    def root(v):
        while parent.get(v, v) != v:
            v = parent[v]
        return v
    count = 0
    for owners in boundaries.values():
        if len(owners) != 2:
            continue
        (p, a, b, d), (q, c, e, f) = owners
        if p == q or d == f:
            continue
        count += 1
        for i, j in ((a, e), (b, c)):
            v, w = root((p, i)), root((q, j))
            parent[w] = v
            parent.setdefault(v, v)
    groups = {}
    for v in parent:
        groups.setdefault(root(v), []).append(v)
    # A moved panel pulls its seam neighbor; two edited panels share the motion.
    correction = [np.zeros_like(p[2]) for p in panels]
    pinned = [np.zeros(len(p[2]), bool) for p in panels]
    for members in groups.values():
        pos = np.array([panels[p][2][i] for p, i in members])
        if np.max(np.ptp(pos, axis=0)) < 1e-7:
            continue
        movement = np.array([np.linalg.norm(panels[p][2][i] - panels[p][1][i]) for p, i in members])
        target = np.average(pos, axis=0, weights=np.maximum(movement, 1e-8))
        for p, i in members:
            correction[p][i] = target - panels[p][2][i]
            pinned[p][i] = True
    for (_, _, points, faces, normals), fix, held in zip(panels, correction, pinned):
        if not held.any():
            continue
        before = points[faces]
        _, edges, _, _ = _edges(faces)
        a, b = edges.T
        degree = np.maximum(1, np.bincount(edges.ravel(), minlength=len(points)))[:, None]
        for _ in range(6):
            total = np.zeros_like(fix)
            np.add.at(total, a, fix[b])
            np.add.at(total, b, fix[a])
            fix[~held] = .78 * (total / degree)[~held]
        points += fix
        after = points[faces]
        n0 = _unit_rows(np.cross(before[:, 1] - before[:, 0], before[:, 2] - before[:, 0]))
        n1 = _unit_rows(np.cross(after[:, 1] - after[:, 0], after[:, 2] - after[:, 0]))
        axis = np.cross(n0, n1)[:, None, :]
        cosine = np.sum(n0 * n1, axis=1)[:, None, None]
        n = normals + np.cross(axis, normals) + np.cross(axis, np.cross(axis, normals)) / np.maximum(1 + cosine, 1e-6)
        normals[:] = n / np.maximum(np.linalg.norm(n, axis=2, keepdims=True), 1e-12)
    return count
