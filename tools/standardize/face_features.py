"""Local registration fields for the moving facial layers on the shared head."""
import numpy as np

def smoothstep(lo, hi, value):
    t = np.clip((value - lo) / (hi - lo), 0, 1)
    return t*t*(3-2*t)

def eye_regions(base, donor):
    """Bound canthus translation and roll, with one transform for adjoining layers."""
    regions = []
    # Paired inner canthus, outer canthus, upper rim and lower rim.
    for side in (0, 1):
        original, wanted = base[side:8:2], donor[side:8:2]
        axis, new_axis = original[1]-original[0], wanted[1]-wanted[0]
        roll = np.arctan2(axis[0]*new_axis[1]-axis[1]*new_axis[0], axis[:2] @ new_axis[:2])
        roll = np.clip(roll, -.12, .12)
        cos,sin = np.cos(roll), np.sin(roll)
        width = np.linalg.norm(new_axis[:2]) / np.linalg.norm(axis[:2])
        height = abs(wanted[2,1] - wanted[3,1]) / abs(original[2,1] - original[3,1])
        # Moderate donor differences: aperture changes without flattening the pupil.
        scale = np.clip((width+height)/2, .90, 1.12)
        vertical = np.clip(height/scale, .94, 1.06) * scale
        matrix = np.array([[cos*scale,-sin*vertical,0],
                           [sin*scale,cos*vertical,0],[0,0,1.]])
        center = original.mean(axis=0)
        center[1] = original[2:4,1].mean()
        translation = np.clip(wanted.mean(axis=0)-original.mean(axis=0),[-.014,-.011,-.005],[.014,.011,.005])
        translation[2] *= .55
        regions.append((center, matrix, translation))
    return regions

def coherent_features(base, target, field):
    """Move overlapping geometry together, with smooth transitions to cheeks and jaw."""
    eyes = eye_regions(base, target)
    lip_center = base[16].copy()
    lip_center[0] = base[14:17,0].mean()
    old_width = abs(base[14,0] - base[15,0])
    new_width = abs(target[14,0] - target[15,0])
    lip_scale = np.clip(new_width / max(old_width, .009), .80, 1.19)
    lip_move = np.clip(target[14:17].mean(axis=0)-base[14:17].mean(axis=0),
                       [-.004,-.013,-.007],[.004,.013,.007])
    lip_move[[0,2]] *= .50

    def warp(points):
        delta = field(points)
        for center, matrix, translation in eyes:
            offset = points - center
            radial = np.linalg.norm(offset[:,:2] / [.031,.022],axis=1)
            strength = (1-smoothstep(.93,1.62,radial))*smoothstep(-.028,.019,points[:,2])
            eye_delta = offset @ (matrix-np.eye(3)).T + translation
            delta = delta + strength[:,None]*(eye_delta-delta)
        offset = points-lip_center
        radial = np.linalg.norm(offset[:,:2]/[.027,.027],axis=1)
        strength = (1-smoothstep(.81,1.55,radial))*smoothstep(-.035,.035,points[:,2])
        strength *= smoothstep(1.456,1.474,points[:,1])
        lip_delta = lip_move + offset * [lip_scale-1,0,0]
        return delta + strength[:,None]*(lip_delta-delta)
    return warp
