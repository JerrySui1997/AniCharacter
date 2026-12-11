"""Measure Studio mesh integrity, digit isolation, and runtime skin deformation."""
import argparse
import json
from pathlib import Path

import numpy as np

from face_glb import Glb
from normalize_models import weights_values
from verify_head_pose import pose_world, skin_primitive


DIGITS = ("Thumb", "Index", "Middle", "Ring", "Little")
SEGMENTS = ("proximal", "intermediate", "distal")


def surface(glb, part):
    node = next(n for n in glb.doc["nodes"] if n.get("name") == part and "skin" in n)
    primitives = glb.doc["meshes"][node["mesh"]]["primitives"]
    attrs = [p["attributes"] for p in primitives]
    counts = [glb.doc["accessors"][a["POSITION"]]["count"] for a in attrs]
    if any(p.get("mode", 4) != 4 for p in primitives):
        raise ValueError("Pose QA requires triangle primitives")
    faces = np.concatenate([
        glb.read(p["indices"]).reshape(-1, 3) + offset
        for p, offset in zip(primitives, np.cumsum([0, *counts[:-1]]))
    ]).astype(np.int64)
    skin = glb.doc["skins"][node["skin"]]
    joint_nodes = {glb.doc["nodes"][i].get("name", "").split("/")[-1]: i for i in skin["joints"]}
    weight = np.zeros((sum(counts), len(skin["joints"])))
    for attr, offset, count in zip(attrs, np.cumsum([0, *counts[:-1]]), counts):
        for layer in range(2):
            suffix = str(layer)
            if "JOINTS_" + suffix not in attr:
                continue
            ids = glb.read(attr["JOINTS_" + suffix])
            w = weights_values(glb, attr["WEIGHTS_" + suffix])
            if not np.isfinite(w).all() or np.any(w<0):
                raise ValueError("Invalid skin weights")
            np.add.at(weight, (np.arange(offset, offset + count)[:, None], ids), w)
    if not np.allclose(weight.sum(axis=1), 1, atol=.002):
        raise ValueError("Skin weights must sum to one")
    joint_columns = {name: skin["joints"].index(i) for name, i in joint_nodes.items()}

    def posed(world):
        return np.concatenate([skin_primitive(glb, node, p, world) for p in primitives])
    return faces, joint_nodes, joint_columns, weight, posed


def magnitudes(points, edges):
    return np.linalg.norm(points[edges[:, 0]] - points[edges[:, 1]], axis=1)


def triangle_area(points, faces):
    tri = points[faces]
    return np.linalg.norm(np.cross(tri[:, 1]-tri[:, 0], tri[:, 2]-tri[:, 0]), axis=1)


def verify(filename, part):
    glb = Glb(filename)
    faces, bones, columns, weight, posed = surface(glb, part)
    rest = posed(pose_world(glb.doc, []))
    if not np.isfinite(rest).all() or faces.min()<0 or faces.max()>=len(rest):
        raise ValueError("Invalid rest geometry")
    edges = np.unique(np.sort(np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]]),axis=1),axis=0)
    lengths = magnitudes(rest, edges)
    area = triangle_area(rest, faces)
    keys = np.rint(rest / .000002).astype(np.int64)
    _, representative, inverse = np.unique(keys, axis=0, return_index=True, return_inverse=True)
    weld = representative[inverse]
    welded_faces = inverse[faces]
    welded_edges = np.sort(np.concatenate([welded_faces[:,[0,1]],welded_faces[:,[1,2]],welded_faces[:,[2,0]]]),axis=1)
    topology_edges, counts = np.unique(welded_edges,axis=0,return_counts=True)
    boundary = rest[representative[np.unique(topology_edges[counts==1])]]
    result = {
        "vertices": len(rest), "triangles": len(faces), "alreadyDegenerateTriangles": int((area<1e-10).sum()),
        "coincidentSplitVertices": int((weld!=np.arange(len(rest))).sum()),
        "weldedBoundaryEdges": int((counts==1).sum()), "weldedNonManifoldEdges": int((counts>2).sum()),
        "poses": {}, "alerts": [],
    }
    if len(boundary):
        # Only the collar is an intentional opening in the Studio body.
        result["boundaryBounds"] = [boundary.min(0).tolist(), boundary.max(0).tolist()]
        if np.any((boundary[:,1]<1.25)|(np.abs(boundary[:,0])>.13)):
            result["alerts"].append("open welded edges outside the collar")
    soles = {side: (rest[:,0]*sign>.02) & (rest[:,1]<.09) for side,sign in [("L",1),("R",-1)]}
    result["restSoleHeightMm"] = {side: float(rest[mask,1].min()*1000) for side,mask in soles.items()}
    if abs(result["restSoleHeightMm"]["L"]-result["restSoleHeightMm"]["R"])>3:
        result["alerts"].append("left/right soles differ by more than 3 mm at rest")

    def measure(label, rotations, group=None, support=None):
        moved = posed(pose_world(glb.doc, [(bones[name], axis, angle) for name,axis,angle in rotations]))
        if not np.isfinite(moved).all():
            raise ValueError(f"{label} produced invalid positions")
        gap = np.linalg.norm(moved-moved[weld],axis=1)
        delta = np.linalg.norm(moved-rest,axis=1)
        after = magnitudes(moved, edges)
        selected = (lengths>.0005) & (delta[edges].max(axis=1)>.0005)
        if selected.any():
            ratio = after[selected]/lengths[selected]
            excess = (after[selected]-lengths[selected])*1000
            worst = rest[edges[selected][np.argmax(excess)]].mean(axis=0).tolist()
        else:
            ratio = np.ones(1)
            excess = np.zeros(1)
            worst = None
        collapse = int(((area>=1e-9) & (triangle_area(moved,faces)<area*.03)).sum())
        row = {
            "movingVertices": int((delta>.0005).sum()), "maxMovementMm": float(delta.max()*1000),
            "maxSplitGapMm": float(gap.max()*1000), "newCollapsedTriangles": collapse,
            "edgeStretchP95": float(np.quantile(ratio,.95)), "edgeStretchP99": float(np.quantile(ratio,.99)),
            "worstEdgeStretch": float(ratio.max()), "maxEdgeIncreaseMm": float(excess.max()),
            "edgesOver150PctAnd3Mm": int(((ratio>1.5)&(excess>3)).sum()),
            "worstStretchRestPosition": worst,
        }
        if gap.max()>.0005:
            result["alerts"].append(f"{label}: split surface gap exceeds 0.5 mm")
        if row["edgesOver150PctAnd3Mm"] or collapse:
            result["alerts"].append(f"{label}: inspect local stretching or collapse")
        if delta.max()<.003:
            result["alerts"].append(f"{label}: pose barely moves the mesh")
        if support:
            mask = soles[support]
            contact = abs(moved[mask,1].min()-rest[mask,1].min())*1000
            row["supportSoleShiftMm"] = float(contact)
            if contact>.5:
                result["alerts"].append(f"{label}: stationary support sole shifts >0.5 mm")
        if group is not None:
            side, digit = group
            others = [name for name in DIGITS if name!=digit]
            own = weight[:,[columns[f"{digit} {seg}_{side}"] for seg in SEGMENTS]].sum(axis=1)
            other = weight[:,[columns[f"{name} {seg}_{side}"] for name in others for seg in SEGMENTS]].sum(axis=1)
            isolated = (own<.00001)&(other>.65)
            row["dominantOtherDigitMotionMm"] = float(delta[isolated].max(initial=0)*1000)
            row["otherDigitVerticesMeasured"] = int(isolated.sum())
            if row["dominantOtherDigitMotionMm"]>.5:
                result["alerts"].append(f"{label}: unrelated digit moves >0.5 mm")
        result["poses"][label] = row

    for side, sign, support in [("L", 1, "R"), ("R", -1, "L")]:
        for digit in DIGITS:
            # Hands are lateral, with palms horizontal. A signed Z turn curls
            # towards the palm; thumb opposition also has a yaw component.
            axis = 1 if digit=="Thumb" else 2
            angles = (23,38,27) if digit=="Thumb" else (33,47,29)
            measure(f"{side} {digit}", [(f"{digit} {seg}_{side}",axis,-sign*angle)
                                      for seg,angle in zip(SEGMENTS,angles)],group=(side,digit),support=support)
        for name, joint, axis, angle in [
            ("shoulder","Upperarm",2,-sign*45), ("elbow","Lowerarm",1,sign*65),
            ("wrist","Hand",2,-sign*32), ("hip","Upperleg",0,-40),
            ("knee","Lowerleg",0,57), ("ankle","Foot",0,26),
        ]:
            measure(f"{side} {name}",[(f"{joint}_{side}",axis,angle)],support=support)
        measure(f"{side} step",[(f"Upperleg_{side}",0,-35),(f"Lowerleg_{side}",0,55),
                                  (f"Foot_{side}",0,-15)],support=support)
    return result


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("glb",type=Path)
    parser.add_argument("--part",default="StudioBody")
    parser.add_argument("--output",type=Path)
    args = parser.parse_args()
    report = json.dumps(verify(args.glb,args.part),indent=2)
    if args.output:
        args.output.write_text(report+"\n",encoding="utf-8")
    print(report)
