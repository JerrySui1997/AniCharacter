# AniCharacter Polygon Hair

Author solid anime hair locks from Bézier guides or reconstruct a hairstyle from an existing mesh. Each lock has a root-to-tip guide in Blender. AniCharacter imports the finished GLB. Forma receives editable solid lofts along the same guides.

## Author strands

1. Run **Open Hair Studio.cmd** and choose **S** to open the strand examples. In Blender, press **N** and choose **AniCharacter → Polygon Hair**.
2. Set the 3D cursor at the intended hair pivot before starting a new set. Use **Head bone** under **Trace from mesh** to use an armature's rest-pose head bone. The **+** next to **Guide set** starts a separate set in the current scene.
3. Pick **Swept Blade**, **Soft Wave**, **Fine Flick**, **Cupped Ribbon** or **Ridged Bang**. Cupped Ribbon has a shallow section and turned-out tip for layered overlaps. Ridged Bang has a fuller, off-centre ridge for the visible foreground fringe. Use **Add strand at cursor**, **Apply preset to selected curve**, or set **Drawing scalp** and click **Draw on scalp**. Drag from the head along the flow, continuing past the scalp where the tip should hang free. The section aligns to the surface while you draw. Choose a clearance in millimetres for above-surface volume.
4. Select the curve for a lock. **Root**, **Body** and **Tip** control width, crown height, the ridge's lateral position and edge lift. Negative edge lift cups the shoulders inward. **Body position** moves the volume along the lock. Use **Finish** to tune the color gradient and the position, width and sharpness of the highlight. Use **Shift+D** on an existing guide to reuse its style with a separately editable path.
5. In Edit Mode, use **G** to move guide points, **Alt+S** to change point radius and **Ctrl+T** for tilt. **Live preview** updates sidebar adjustments and Object Mode transforms and rebuilds the curve after you leave Edit Mode. If a guide folds through itself, reduce its width or tilt, or open the bend. Warnings identify sets with automatically adjusted locks or geometry that could not rebuild.
6. Use **Save GLB** for the closed polygon mesh, including its root-to-tip UVs and vertex colors. **Save guide lofts** exports editable Forma sections. Select **Set geometry** to adjust segment spacing, section sides and the triangle budget for the set.

The strand example includes three profile samples and **Midnight Side Sweep**, a layered fringe on a mannequin. Both sets are editable via **Guide set**. The profile set is hidden in the saved scene. Unhide its output and hide the mannequin set to inspect the profiles in the viewport.

In **Tip → Taper profile**, choose **Glacier Ponytail** for a fuller end, **Groza Fringe** for a narrower curved bang, **Groza Ponytail** for a longer soft taper, or **Gene Layered** for a thin overlapping ribbon. **Width** in the Tip tab sets the width entering the end cap. **Tip rounding (mm)** sets the length of the rounded cap. Increase the mesh resolution if a very short or low-resolution lock needs a rounded cap.

In **Body → Ridge crease**, increase the value to form two angled faces across the lock. At 80% the crest also becomes a hard shading edge in the exported mesh. **Ridge offset** moves the crest across the section, and **Crown height** controls how steep the faces are. Ridged Bang starts with an angular crest.

## Open the traced examples

Choose **K** for Kestern or **T** for Telimia. The launcher enables the hair panel for that session. You can also drop a different guide scene onto the launcher. It finds Blender on PATH or uses its known installation on this machine. Set `ANICHARACTER_BLENDER` to select another executable.

The launcher opens the revised examples under `assets/local/polygon-hair/v2`. Each folder includes the authoring scene, importable hair GLB, guide lofts and measurements from the exported GLB. The examples retain their source credits. To enable the tool in other Blender projects, use **Edit → Preferences → Add-ons → menu → Install from Disk** with `assets/local/polygon-hair/Polygon Hair Tools.zip`. Tested in Blender 5.2.

## Trace another hairstyle

1. Load the character in its neutral pose at real-world scale, with one Blender unit per metre. Select the hair surfaces in Object Mode, or select specific faces in Edit Mode. When a mesh also contains ornaments, choose the hair material and leave **Active material only** enabled.
2. Set **Head bone** to the rest bone used for the receiving head mount, or place the 3D cursor at that pivot. For models with continuous hair UVs, enter the UV layer name in **Flow UV map**. This lets the tracer separate adjoining locks at texture seams. With the field empty it estimates flow from distances along the surface.
3. Use **Fit guide surface** for an existing hairstyle. Leave **Drawing scalp** empty when the guide already covers the head. For an incomplete hairstyle you can select a head mesh to generate an additional inner layer. Open **Trace from mesh** and click **Trace selected hair mesh**. Hide the donor hair in the Outliner when comparing the reconstruction.
4. Inspect the parting, bangs and tips from the front, side and above. Adjust traced curves as needed. To supply your own lock, draw an open Bézier or poly curve from root to tip, select it, click **Add selected curves**, then **Rebuild hair**. If a single chart covers multiple bangs, trace smaller face selections individually or draw replacement guides.
5. Set **Triangle budget** before rebuilding. Fitted locks preserve the guide borders, transfer the source shading normals and receive new longitudinal UVs and vertex color. An open guide sheet produces a two-sided open panel. During edits, two panels sharing the same original edge stay joined at that seam. **Lens**, **Ridge** and **Oval** create procedural closed locks. Section sides and length-segment settings control those procedural profiles and the guide lofts.

**Save GLB** exports a rigid, head-local hair part. On the local Groza reference choose **Hairstyle → Hair library → + Import hair GLB**. The standard character displays its packaged hairstyles, including the repaired style in the trial character below. A different head can require guide adjustments around its forehead, ears and crown. Hair motion and spring bones are outside this version.

**Save guide lofts** writes native Forma sections in head-local millimetres. These closed, convex-section volumes approximate the fitted hairstyle for CAD editing. Open the `-hair.glb` to inspect the fitted game asset shown in the examples. With the Forma CLI on PATH, build the lofts using `forma eval --unit mm --strict --scene --out review.glb style-guide-lofts.forma`.

## Batch build

Run this from the project root with Blender on PATH. Replace the mesh and bone names with names in the Blender Outliner.

```powershell
blender --background --factory-startup --disable-autoexec --python-exit-code 1 --python tools/polygon_hair/build.py -- --input model.glb --mesh Hair --material Hair --head-bone Head --uv UVMap --name MyStyle --output assets/local/polygon-hair/MyStyle --triangle-budget 12000
```

Supply multiple meshes by repeating `--mesh`. Use `--anchor X Y Z` for a manual Blender-space mount, `--scalp X Y Z` to identify the root end by proximity, and `--flow U`, `V` or `GEODESIC` to override automatic flow. Record provenance using `--author`, `--source-url` and `--terms`. A build writes a working Blender scene, GLB, Forma program and JSON report. The report includes source SHA-256, skipped patches, strand count, automatically adjusted locks and actual triangle count.

Run the donor-independent editing and export check with `blender --background --factory-startup --disable-autoexec --python-exit-code 1 --python tools/polygon_hair/smoke.py`.

## Faceted or noisy guides

Isolate the hair, apply its real-world size in metres, and run the optional surface preparation before the normal batch build. It writes a fresh guide object called `Wig` with smooth shading. It rebuilds the surface material. Retain the original for texture and rig work.

```powershell
blender --background --factory-startup --disable-autoexec --python-exit-code 1 --python tools/polygon_hair/prepare_coarse.py -- --input coarse-hair.glb --output prepared-hair.glb
```

On a joined sculpt, mark the bounds of each bang you need to edit. A connected surface can otherwise become one guide for most of the hairstyle. The local trials include a matched comparison, the editable guides, and an importable standard character with the repaired Kestern style. [Hair repair trial](../../assets/local/polygon-hair/tripo-trial/Trial%20results.md)

## Implementation references

Animal Logic describes the importance of keeping an explicit outer silhouette surface and maintaining correspondence as a lock bends. Our fitted mode retains the guide surface throughout reconstruction and binds it to the editable curves. [Hair Tubes, SIGGRAPH Asia 2023](https://animallogic.com/wp-content/uploads/2023/12/HairTubes.pdf)

The remesher inserts face centers and flips eligible interior edges, drawing on the topology operation in √3 subdivision. It protects borders and sharp ridges and uses plane-error costs to reduce the result to budget. [Kobbelt, √3-Subdivision](https://www.graphics.rwth-aachen.de/publication/03172_03138/) · [Garland and Heckbert, Surface Simplification Using Quadric Error Metrics](https://www.cs.cmu.edu/~garland/quadrics/)

VRoid Studio exposes per-hair strand shape, width, thickness, twist and texture controls. These informed our editable section and tilt controls. [VRoid hairstyle guide](https://vroid.pixiv.help/hc/en-us/articles/900005678786-How-do-I-customize-hairstyles)

Reusable profiles and direct curve editing informed the strand presets and section controls. [Anime Hair Maker](https://superhivemarket.com/products/anime-hair-maker) · [Stylized Hair PRO](https://www.deantools.dev/blender-tools/stylized-hair-pro)

Drawing over a surface, editing its flow and generating UVs informed the scalp drawing action and root-to-tip UVs. [Hair Tool](https://joseconseco.github.io/HairTool_3_Documentation/) · [Sisir](https://sisir.sisir-hairtool.workers.dev/)

Independently editable hair modifications informed the per-guide controls. [GBH Tool](https://gixo.xyz/GBHToolDocs/)

The Forma exporter emits native Forma-Pipe lofts with matched station sections. [Forma implementation](https://github.com/wrong-nebula/forma)
