"""Regressions for a cupped, hooked bang with a narrow terminal edge."""
import sys
from pathlib import Path
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import surface


class FittedLockTest(unittest.TestCase):
    def test_a_guide_edit_carries_its_shared_seam_on_the_other_chart(self):
        a = np.array([(0., 0, 0), (.02, 0, 0), (0, .02, 0)])
        b = np.array([(.02, 0, 0), (0, 0, 0), (0, -.02, 0)])
        faces = np.array([(0, 1, 2)])
        normals = np.array([[[0., 0, 1]] * 3])
        moved = a + np.array([0, 0, .005])
        neighbor = b.copy()
        count = surface.stitch_panels([('hair', a, moved, faces, normals.copy()),
                                     ('hair', b, neighbor, faces, normals.copy())])
        self.assertEqual(count, 1)
        np.testing.assert_allclose(moved[[0, 1]], neighbor[[1, 0]], atol=1e-7)
        self.assertGreater(neighbor[0, 2], .0049)

    def test_preserves_border_and_changes_connectivity_within_budget(self):
        points, faces = [], []
        for i in range(11):
            t = i / 10
            for j in range(5):
                across = j / 2 - 1
                points.append((.025 * across * (1.05 - t) + .045 * t**5,
                               .014 * across**2 + .007 * across**3, -.15 * t + .045 * t**8))
                if i and j:
                    a = len(points) - 1
                    faces.extend(((a - 6, a - 5, a), (a - 6, a, a - 1)))
        points, faces = np.asarray(points), np.asarray(faces)
        out, tris = surface.retessellate(points, faces, 136)
        self.assertLessEqual(len(tris), 136)
        self.assertGreater(len(tris), len(faces))
        boundary = [i for i in range(len(points)) if i // 5 in (0, 10) or i % 5 in (0, 4)]
        for point in points[boundary]:
            self.assertLess(np.linalg.norm(out - point, axis=1).min(), 1e-8)
        self.assertGreater(sum(np.linalg.norm(points - p, axis=1).min() > 1e-6 for p in out), 12)
        area = np.linalg.norm(np.cross(out[tris[:, 1]] - out[tris[:, 0]], out[tris[:, 2]] - out[tris[:, 0]]), axis=1)
        self.assertGreater(area.min(), 1e-14)


if __name__ == '__main__':
    unittest.main()
