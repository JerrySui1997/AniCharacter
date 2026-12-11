# Anime Starter source

The starter derives from **Eden #4115**, a Broadside character created by Matt Mason and Vector Meldrew, with character design and 3D by Vector Meldrew and low-poly production by Polygonal Mind. Broadside explicitly dedicated this numbered character to the public domain under CC0 1.0. The official character page, the original VRM metadata and the archive README all state CC0.

- [Eden #4115](https://broadside2037.com/vrchat-avatars/anime-blue-hair-eden-4115)
- [Broadside license](https://broadside2037.com/licence)
- [Broadside credits](https://broadside2037.com/credits)
- [CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/)
- [Exact original download](https://broadside2037.com/api/vrm/4115?download=1)

| File | SHA-256 |
| --- | --- |
| Eden-Broadside-4115.zip | 14eb2d4c80ec7083b5950bc72e727eb1a0fa3bb1e552ff4ed4d4aa1ad533513a |
| Eden-Broadside-4115.vrm | 2fccad12e6bd4ea1cdb6fb3f168923e2a6fb335d4743c812d14d70c9457351c3 |

The unmodified archive in `source/Eden-Broadside-4115.zip` includes the exact upstream VRM and README. From the project root, create `.cache/open/eden` and extract the archive there. Run `node tools/cc0/prepare.mjs` to reproduce `.cache/open/base.glb` and `assets/open/base-pack.js`. The script verifies the VRM checksum. Add `--source-eyes` to retain the original painted iris graphics in a local build.

The starter retains Eden's 9,082 triangles, UVs, source skeletal rig, vertex weights, inverse binds, and all 17 native expression targets. Preparation rotates the model to +Z forward, names the humanoid bones and groups triangles into 10 skinned editing surfaces. It adds jaw taper, eye scale, eyebrow tilt and pupil scale targets. The eyebrows are painted on the face texture, so the eyebrow control deforms that region of the face mesh. The generated asset repaints the iris motifs and applies clean slate colors to the clothing. Where the source expression deltas contain nonfinite components, the converter substitutes zero so expression bounds can be computed.
