# Girush Young Warrior

Girush released the Young Warrior base, rig and textures under CC0. The archive README and the artist’s listing both permit editing and commercial redistribution. [Original listing](https://opengameart.org/content/base-rigged-stylized-humanoid-character-yw) · [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)

The unmodified source archive is `assets/girush/girush-original.7z` in the project. Its SHA-256 is `89b885ce4acb7663c236d4602b4f6e44e3384e153049f897f9b383ceee16aacb`. The converted GLB includes the artist, license, original URL and archive hash in the file itself.

## Using the body

Choose **Import character** and select `models/Girush Young Warrior.glb` from the extracted portable ZIP, or `assets/girush/neutral.glb` in the project. Use the Body panel to edit proportions. The model has 65 joints and stands about 1.87 m tall. The surfaced torso, arms, hands, legs and feet make it suitable for fitting clothing. The source has no facial shape keys.

## Conversion

The GLB keeps the source armature, weights and UVs. It uses the original body, face and eye textures in portable materials. The conversion omits the hair, evaluates the mirrored head, repairs the left eye, converts to meters and faces the model toward +Z. It preserves original joint names in `extras.originalName` wherever a joint was given a humanoid name. These names identify the 14 landmarks used by the editor’s body controls. Blender reimport confirmed the dimensions, visible eyes and skin deformation in a 70-degree forearm bend.

To reproduce the GLB from the project root, extract the source archive so the Blender file and its PNGs are next to each other. Open that file in background Blender with `--disable-autoexec --python-exit-code 1 --python assets/girush/export.py`. Run `node assets/girush/clean.mjs` and then `node assets/girush/attribution.mjs`.
