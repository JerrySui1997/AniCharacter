"""Register the real Stylized Woman hands to the existing five-finger Studio rig."""
import numpy as np


# Digit centerlines traced on the original donor's orthographic topology view.
# Coordinates are proximal, intermediate, distal and terminal in that order.
FINGERS = {
    "Little": [(307, 590), (292, 504), (283, 402), (275, 343)],
    "Ring": [(398, 548), (386, 400), (370, 271), (369, 175)],
    "Middle": [(519, 522), (521, 377), (524, 229), (525, 87)],
    "Index": [(657, 542), (668, 413), (687, 279), (696, 154)],
    "Thumb": [(712, 866), (765, 756), (852, 655), (934, 585)],
}
SEGMENTS = ("proximal", "intermediate", "distal")


def unit(vector):
    return vector / np.linalg.norm(vector)


def donor_landmarks(pos, faces):
    low, high = pos.min(0), pos.max(0)
    height = high[2] - low[2]
    middle = (low[0] + high[0]) / 2
    outer = (pos[:, 0] > middle + .60*(high[0]-middle)) & (pos[:, 2] > low[2]+.25*height)
    sample = pos[outer]
    axis = np.linalg.svd(sample-sample.mean(0), full_matrices=False)[2][0]
    axis *= np.sign(axis[0])
    along = pos @ axis
    mask = outer & (along > along[outer].max()-.113*height)
    patch = pos[np.unique(faces[mask[faces].all(1)])]
    normal = np.linalg.svd(patch-patch.mean(0), full_matrices=False)[2][-1]
    normal *= 1 if normal[2]>.18 or (abs(normal[2])<=.18 and normal[1]<0) else -1
    up = unit(axis-normal*np.dot(normal,axis))
    right = unit(np.cross(up,normal))
    basis = np.column_stack((right,up,normal))
    screen = patch @ basis
    bounds = np.stack([screen.min(0),screen.max(0)])
    center = bounds.mean(0)
    size = np.ptp(bounds,axis=0)[:2].max()*1.15

    def landmarks(pixels):
        xy = (np.asarray(pixels)/1200-.5)*[size,-size] + center[:2]
        distance = np.linalg.norm(xy[:,None]-screen[None,:,:2],axis=2)
        nearest = np.argsort(distance,axis=1)[:,:10]
        values = screen[nearest,2]
        z = (values.min(1)+values.max(1))/2
        return np.column_stack((xy,z))@basis.T

    wrist = landmarks([(486, 1015)])[0]
    # Elbow cross-section in the undeformed donor, immediately above the forearm.
    band = pos[(abs(pos[:,2]-(wrist[2]+.112*height))<.006*height)&(pos[:,0]>.18*height)]
    elbow = (band.min(0)+band.max(0))/2
    return wrist, elbow, {name:landmarks(pixels) for name,pixels in FINGERS.items()}, normal, height


def closest_segment(points, chain):
    steps = np.diff(chain,axis=0)
    relative = points[:,None,:]-chain[:-1]
    fraction = np.sum(relative*steps,axis=-1)/np.sum(steps**2,axis=-1)
    scaled = np.clip(fraction,0,1)
    distance = np.linalg.norm(relative-scaled[:,:,None]*steps,axis=2)
    segment = np.argmin(distance,axis=1)
    rows = np.arange(len(points))
    return distance[rows,segment], segment+scaled[rows,segment], fraction[:,0]


def fit_hand(pos, faces, side, body, joints):
    if side not in (-1,1):
        raise ValueError("side must be +1 or -1")
    wrist, elbow, chains, normal, height = donor_landmarks(pos,faces)
    mirrored = np.array([side,1,1])
    points = pos*mirrored
    lookup = {key.split("/")[-1].casefold():value for key,value in joints.items()}
    label = "l" if side == 1 else "r"

    def joint(name):
        return lookup[f"{name.casefold()}_{label}"]

    wrist_id, target_wrist = joint("hand")
    target_elbow = joint("lowerarm")[1]
    target = {}
    ids = {}
    for name in FINGERS:
        entries = [joint(f"{name} {segment}") for segment in SEGMENTS]
        ids[name] = [entry[0] for entry in entries]
        pivots = np.stack([entry[1] for entry in entries])
        # Match the original Studio fingertip to its own distal joint ray.
        ray = unit(pivots[-1]-pivots[-2])
        offset = body-pivots[-1]
        axial = offset@ray
        radial = np.linalg.norm(offset-axial[:,None]*ray,axis=1)
        candidates = axial[(radial<.009)&(axial>0)&(axial<.026)]
        extension = np.quantile(candidates,.94) if len(candidates) else np.linalg.norm(pivots[-1]-pivots[-2])*.75
        target[name] = np.vstack((pivots,pivots[-1]+ray*extension))

    def frame(w, chains):
        advance = unit(chains["Middle"][0]-w)
        across = chains["Index"][0]-chains["Little"][0]
        across = unit(across-advance*np.dot(across,advance))
        return np.column_stack((advance,across,np.cross(advance,across)))

    start = frame(wrist,chains)
    end = frame(target_wrist,target)
    # The negative side was reflected into the positive donor frame. Reflect
    # that frame back when mapping so the existing triangle winding is retained.
    end[:,2] *= side
    factor = np.linalg.norm(target["Middle"][0]-target_wrist)/np.linalg.norm(chains["Middle"][0]-wrist)
    def palm_map(coords):
        return (coords-wrist) @ start @ end.T * factor + target_wrist

    source_controls = np.vstack([wrist, wrist-(chains["Middle"][0]-wrist)*.55, *chains.values()])
    target_controls = np.vstack([target_wrist,target_wrist-unit(target_wrist-target_elbow)*np.linalg.norm(source_controls[1]-wrist)*factor,*target.values()])
    # Smooth real landmark offsets over the palm and adjoining finger webs.
    radius = .019*height
    def kernel(a,b):
        d = a[:,None,:]-b[None,:,:]
        return np.exp(-np.sum(d*d,axis=-1)/(2*radius**2))

    coeff = np.linalg.solve(kernel(source_controls,source_controls)+np.eye(len(source_controls))*.00005,
                            target_controls-palm_map(source_controls))
    mapped = palm_map(points)
    eligible = (points[:,0] > .17*height) & (np.linalg.norm(points-wrist,axis=1)<.17*height)
    mapped[eligible] += kernel(points[eligible],source_controls)@coeff
    donor_faces = faces[eligible[faces].all(1)]

    # Digit influence is confined to its own mesh strip once past the web.
    # Within the web, blend a single proximal influence into the palm.
    flat_points = points - (points@normal)[:,None]*normal
    scores = []
    parameters = []
    bases = []
    for chain in chains.values():
        flat_chain = chain - (chain@normal)[:,None]*normal
        distance, parameter, base = closest_segment(flat_points,flat_chain)
        scores.append(distance)
        parameters.append(parameter)
        bases.append(base)
    distances = np.stack(scores,axis=1)
    parameters = np.stack(parameters,axis=1)
    thumb = tuple(FINGERS).index("Thumb")
    nearest = distances[:,:thumb].argmin(axis=1)
    rows = np.arange(len(points))
    # Resolve ordinary digits independently. Share weights through the
    # thumb/index web where the two anatomical fields overlap.
    transition = .020*height
    difference = distances[rows,nearest] - distances[:,thumb]
    thumb_share = np.clip(.5+difference/(2*transition),0,1)
    thumb_share = thumb_share*thumb_share*(3-2*thumb_share)
    affinity = np.zeros_like(distances)
    affinity[:,thumb] = thumb_share
    affinity[rows,nearest] = 1-thumb_share
    bone_ids = np.array([wrist_id, *[i for group in ids.values() for i in group]])
    dense = np.zeros((len(points),len(bone_ids)))
    dense[:,0] = 1
    for index in range(len(FINGERS)):
        parameter = parameters[:,index]
        base_fraction = bases[index]
        influence = np.clip((base_fraction+.42)/.76,0,1)
        influence = influence*influence*(3-2*influence)
        influence *= affinity[:,index]*eligible
        # Each surface knuckle splits the two adjacent bones, except its palm root.
        continuous = np.clip(parameter-.5,0,2)
        segment = np.minimum(np.floor(continuous).astype(int),1)
        t = continuous-segment
        t = t*t*(3-2*t)
        start_index = 1+3*index
        dense[rows,start_index+segment] = influence*(1-t)
        dense[rows,start_index+segment+1] = influence*t
        dense[:,0] -= influence
    strongest = np.argsort(-dense,axis=1,kind="stable")[:,:4]
    joint_ids = bone_ids[strongest].astype(np.uint16)
    weights = np.maximum(0,np.take_along_axis(dense,strongest,axis=1))
    weights = (weights/weights.sum(axis=1,keepdims=True)).astype(np.float32)
    return {"positions":mapped,"faces":donor_faces,"joint_ids":joint_ids,"weights":weights,
            "source_wrist": wrist*mirrored,"source_elbow":elbow*mirrored}
