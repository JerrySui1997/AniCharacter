"""Shape the Fixed body collar in the studio coordinate frame."""
import numpy as np


def ease(low, high, values):
    t = np.clip((values - low) / (high - low), 0, 1)
    return t*t*(3 - 2*t)


def shape_fixed_collar(pos, neck):
    """Round the registered shoulder shelf into the neck, using the sloping head rim as the limit."""
    rim = pos[neck]
    center = (rim.min(0) + rim.max(0)) * .5
    radii = np.ptp(rim[:, [0, 2]], axis=0) * .5
    horizontal = pos[:, [0, 2]] - center[[0, 2]]
    radius = np.linalg.norm(horizontal / radii, axis=1)
    plane = np.column_stack((rim[:, 2] - center[2], np.ones(len(rim))))
    slope, height = np.linalg.lstsq(plane, rim[:, 1], rcond=None)[0]
    below = np.maximum(height + slope * horizontal[:, 1] - pos[:, 1] - .003, 0)
    # The upper trapezius rises behind the clavicle; taper the lift toward the throat.
    posterior = 1 - .58 * ease(.002, .055, horizontal[:, 1])
    medial = np.exp(-((radius - 1.12) / 1.05)**2)
    falloff = ease(1.327, 1.390, pos[:, 1]) * (1 - ease(2.9, 3.9, radius))
    lift = .021 * (1 - np.exp(-below / .022)) * medial * posterior * falloff
    lift[neck] = 0
    pos[:, 1] += lift
    pos[:, [0, 2]] += horizontal * (lift / .087)[:, None]
