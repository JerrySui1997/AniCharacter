# Blender-Chan free source

Amarillo (@AmarilloArts_) created the mesh, rig, materials and shape keys. The artist offers `BlenderChan - Free.blend` under CC0 1.0 and gives the paid edition separate terms. [Free download and artist’s license](https://amarilloarts.itch.io/blender-chan) · [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)

AniCharacter’s **Amarillo · CC0** base uses a real-time adaptation of the free file. It puts the eyes, lids, mouth and hair into one assembled space and keeps the deforming skeleton, mirrored gloves and boots. It uses portable materials and omits the Blender logo, animation controllers and helper add-on. The source has gaps under the costume. Continue to cover those areas or model the missing skin when creating new clothing.

To rebuild the runtime, download `BlenderChan - Free.blend` from the artist and place it in `assets/amarillo/` (SHA-256 `f2e6cf2ccc7799bb614a0b6ef982a2b9bbd446884c358796d5ba5eba5f2c22ad`). From the project root, run `tools/amarillo/extract.py` and then `tools/amarillo/extract_attachments.py` in background Blender with the free file open and automatic Python execution disabled. Run `tools/amarillo/convert.py` with Python, NumPy and Pillow to produce `assets/amarillo/base-pack.js`. This pack supports projects that use the archived Amarillo starter.
