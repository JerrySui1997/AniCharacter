"""Triangulate the unwrapped abdominal patch in Blender's constrained mesher."""
import sys
from pathlib import Path

from mathutils import Vector, geometry
import numpy as np

work = Path(sys.argv[-1])
domain = np.load(work / "abdomen-domain.npz")
uv = domain["points"]
n = int(domain["boundary"])
_, _, faces, vertex_ids, _, face_ids = geometry.delaunay_2d_cdt(
    [Vector(tuple(row)) for row in uv], [], [list(range(n))], 1, 1e-7)
if any(len(ids) != 1 for ids in vertex_ids):
    raise ValueError("Abdominal contour crosses or contains duplicate samples")
tri = [[vertex_ids[k][0] for k in face] for face, source in zip(faces, face_ids) if source]
np.save(work / "abdomen-tri.npy", np.asarray(tri, dtype=int))
