# Character standardization

The [local working guide](../../assets/local/standardized/README.md) links the ready-to-use mixer, the all-eight example recipe and the eight individually normalized models.

## Fit the body and head

From the project root, use Python 3.11+ with NumPy and Pillow. Prepare the private normalized models described below and the original Kestern carrier at `output/Kestern/Kestern.glb`. Stylized-Basemesh-Woman.fbx supplies the bare body cage. Lan supplies the limb rig and the previously fitted physique guide. Kestern supplies the head, its 64 native shape keys and the head and hair joints.

```text
python tools/standardize/face_glb.py
python tools/standardize/fit_native_body.py Lan
python tools/standardize/fit_physique.py
python tools/standardize/verify_body_shape.py
blender --background --factory-startup --disable-autoexec --python-exit-code 1 --python tools/standardize/read_stylized_fbx.py
python tools/standardize/build_stylized_body.py
python tools/standardize/merge_body.py --body .cache/standardize/stylized-body/Stylized-fitted.glb --seam .cache/standardize/stylized-body/Stylized-fit.json --output assets/local/standardized/Body-carrier.glb
python tools/standardize/fit_faces.py
python tools/standardize/verify_faces.py
python tools/standardize/verify_head_pose.py assets/local/standardized/Character-standard.glb .cache/standardize/stylized-body/Stylized-fit.json
```

The FBX extractor takes the original file from Downloads or accepts a local path after `-- --source`. It records the Body object's coordinates, polygon membership and per-corner UVs. The fitter places its soles, pelvis, knees, shoulders and wrists in the studio frame and uses measured torso and limb sections to shape its profile. It registers the individual fingers against the studio rig, smooths transferred weights over connected joint regions and joins the original donor neck boundary to the fourteen Kestern head vertices. The body and head share normals, paint and weights at the join.

After assembly, run `python tools/standardize/verify_stylized_pose.py "assets/local/standardized/Studio character.glb"` for limb, finger, grounding and stretch checks. Run `blender --background --factory-startup --disable-autoexec --python-exit-code 1 --python tools/standardize/save_stylized_blend.py` to restore the original donor quad faces in the editable Blender file. This checks the saved and reopened body against the studio's evaluated vertex positions.

To repeat the physique measurements, run `blender --background --disable-autoexec --python-exit-code 1 --python tools/standardize/groza_reference.py` with the private reference at `.cache/mmd/groza.glb`. The script takes cross-sections through the actual mesh triangles, using bone landmarks to locate comparable sections, and writes `.cache/standardize/groza-physique/reference.json`. The character build uses the authored section tables and can run independently of the reference model.

The face fit reads the eight neutral donor GLBs in `assets/local/morph-sources/`. Registered eye and mouth regions move their adjoining geometry together, with smooth transitions into the cheek and jaw. Native Kestern expressions remain available. The standard Blink and Happy targets combine the authored closing base with each eyelid shape. The A vowel uses the authored A target. Per-identity corrective targets evaluate the fit on posed geometry and apply at the product of identity and expression weights. `verify_features.py` compares a prior GLB and a new neutral GLB for iris distortion, highlight displacement, lip compression, visible iris pixels and oral opening.

## Fit the physique sliders

Fixed body's **Build** and **Muscularity** controls use separate shapes for both ends of each slider. The shoulder and hip shapes also respond to combinations of controls. Groza blends those shapes with its fitted deformation where the surface match is weak. Other imported models use the landmark-based controls.

To regenerate the local slider pack from the original fitted GLBs, pass the installed [Sculta CLI](https://github.com/wrong-nebula/sculta) script to Blender. The compiler writes `assets/local/standardized/Body physique profiles.json`. It also saves [Fixed body physique.blend](../../output/Fixed%20body%20physique.blend) with six shape keys on `StudioBody`.

```text
blender --background --factory-startup --disable-autoexec --python-exit-code 1 --python tools/standardize/author_body_physique.py -- --sculta <path-to-sculta.mjs>
node tools/standardize/check_body_sliders.mjs
node tools/build.mjs
```

The pack matches the exact source GLB and primitive. The local workspace build registers the pack. The portable build includes the landmark-based slider improvements and Girush. GLB exports bake the chosen shape into the rest mesh and preserve its rig.

## Assemble and open the editor

New local characters use **Standard Body**, assembled from the user's `output/BaseBodyMesh_Fixed.blend`. Each forearm uses a uniform fit through its middle and blends into the shared elbow and wrist. The five authored openings connect to the shared head, hands and feet. Saved characters retain their dial settings.

The local Groza repair starts with the skin primitive from the converted PMX in `.cache/mmd/groza.glb`. Using the fitted Stylized Woman hand and foot meshes, run the following from the project root. The final merge and face fitting use the same scripts above, with `Groza-fitted.glb` and `Groza-fit.json` from `.cache/standardize/groza-base`. Supply `--carrier` and `--out` to `assemble.mjs` when creating either additional body so the existing Studio character and recipe retain their asset hash.

```powershell
$blender = 'D:/Program Files/Blender Foundation/Blender 5.2/blender.exe'
python tools/standardize/groza_lower.py
& $blender -b --factory-startup --python-exit-code 1 --python tools/standardize/groza_arms.py
& $blender -b --factory-startup --python-exit-code 1 --python tools/standardize/groza_hands.py
python tools/standardize/groza_torso.py --blender $blender
python tools/standardize/skin_groza_body.py --blender $blender
```

Prepare the two [fitted hairstyles](hair.md), then run the commands below in the project root. Assembly binds the fitted hair to the shared head joint, retains the artists' materials and UVs, and embeds the source credits. glTF material variants and a masked material preserve the saved hairstyle in ordinary viewers.

```text
node tools/standardize/assemble.mjs
node tools/build.mjs
node tools/serve.mjs
```

With the local server running, [open the full body](http://127.0.0.1:4163/#body) or [the all-eight face example](http://127.0.0.1:4163/#all-eight). The links reuse existing fitted characters. The workspace HTML loads the private character offline. The portable ZIP offers built-in studio presets and the CC0 Girush body under **Create New Character**.

Run `node tools/standardize/browser-check.mjs` for the offline workflow, or pass `http://127.0.0.1:4163/` to also check the server link. The check covers rendered identity endpoints, hair selection, iris occlusion under a full blink, recipe and project persistence, exported GLB weights and the all-eight example.

## Full-character catalog

The private catalog is `assets/local/standardized/models/catalog.json`. Each folder contains `Character.glb` and `model.json`. Individual models keep their own meshes, rigs, skins, and source expression targets where present. The common scene frame is Y-up and +Z forward, grounded at zero, with total visible rest height 1.70 m. The registration matrix and original display-unit measurements are recorded per model. Arm and leg proportions and the original bind stance remain source-specific. The meshes do not share topology, bind poses or transferable skin weights.

The normalization metadata is in `asset.extras.aniNormalization`. Bone roles are declared on participating skin nodes with `extras.humanoidBone`, while node `extras.partSlot` and mesh `extras.primitivePartSlots` identify geometry. Some materials cover several roles or have unresolved source names. Those slots are marked mixed or ambiguous. Check each model manifest before attempting a part swap.

Use Blender 5.2 or compatible on Windows. Stage the six original FBX/Blender inputs from the private donor archives, then normalize and verify them. The Kestern and Telimia GLB inputs are used directly.

```powershell
$blender = 'D:/Program Files/Blender Foundation/Blender 5.2/blender.exe'
foreach ($model in @('Mishu', 'Cyber Girl', 'Audrey', 'Eri', 'Kuchencier', 'Lan')) {
  & $blender -b --factory-startup --disable-autoexec --python-exit-code 1 --python tools/standardize/stage_models.py -- $model
  if ($LASTEXITCODE -ne 0) { throw "Staging failed for $model" }
}
python tools/standardize/normalize_models.py
& $blender -b --factory-startup --disable-autoexec --python-exit-code 1 --python tools/standardize/verify_models_blender.py
```

Keep source and generated GLBs private. The catalog includes models whose creators permit the purchaser to modify locally and restrict asset redistribution. Consult each donor's source and terms before any use outside the private workflow.

