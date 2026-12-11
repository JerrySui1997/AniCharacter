# Build the Hiyori base

AniCharacter's Hiyori base derives from HENGE's *Mizunashi Hiyori* (水無ひより), model and textures dedicated to the public domain by its creator. The author explicitly licenses the original FBX and associated texture folders for software embedding, modification and redistribution. Use the creator's download or the documented CC0 fixture mirror. The retained avatar contains the all-mesh outdoor outfit and source textures. The Unity project, shader package, animator controllers and VRChat SDK are separate and unnecessary for this converter.

- [Author's CC0 model and license terms](https://booth.pm/en/items/6120660)
- [Pinned public Hiyori model and texture fixture](https://github.com/hiinaspace/liltoon-godot/tree/4c3c5ed51137466bac26a2cb28687cb527fb2e73/unity/hiyori_fixture/Assets/Henge/MizunashiHiyori_202409)
- [Mirror provenance notice](https://github.com/hiinaspace/liltoon-godot/blob/4c3c5ed51137466bac26a2cb28687cb527fb2e73/unity/hiyori_fixture/README.md)
- [CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/)

Use Blender 5.2's bundled Python with NumPy. Supply the directory containing `FBX/mizunashi2024.fbx` and the author's `Texture` PNGs. The converter checks the input FBX SHA-256 `052789d550cafb6bf7179496cd3f2cf585d3e1784d83d8e99b7855061e024393` before opening it.

```powershell
blender --background --disable-autoexec --python-exit-code 1 -P tools/hiyori/convert.py -- --source-dir path/to/MizunashiHiyori_202409 --output "assets/hiyori/Mizunashi Hiyori.glb"
```

The transfer preserves source UVs, source rest hierarchy, source skin (up to four normalized influences per vertex), and all 122 native face targets. Six selected source meshes are assembled into the clothed avatar and divided into twelve named editing surfaces. The asset palette records source launch colors and lists the surfaces each color can affect. Hair has one editable color surface backed by the original atlas.

The editor aliases `blink`, `blinkLeft`, `blinkRight`, `aa`, `happy`, `joy`, `browTilt`, `pupilSize`, and `eyeScale` are copied or combined from native controls. `jawTaper` is a localized authored geometry target. Default morph weights are zero. The portable lighting approximates the original lilToon presentation with custom per-corner shade values, the source facial normal texture, and a subdued transparent visor. The original layered albedo textures remain embedded. The default outfit uses the creator's merged, physically fitted mesh pieces and its own head-to-toe underlying skin surface.
