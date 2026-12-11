# Fitting the saved hairstyles

Run from the repository root with Blender 5.2, auto execution disabled. The scripts read the original ZIPs in `assets/local/morph-sources` and stage only required members in a temporary directory; nothing is installed or fetched. `output/Kestern/Kestern.glb` is the default target. Use `--archive`, `--target`, and `--output` to override paths. Files in `assets/local` remain local; consult each SOURCE.md for rights.

```powershell
& 'D:/Program Files/Blender Foundation/Blender 5.2/blender.exe' --background --disable-autoexec --python-exit-code 1 --python tools/standardize/fit_hair.py -- Telimia
& 'D:/Program Files/Blender Foundation/Blender 5.2/blender.exe' --background --disable-autoexec --python-exit-code 1 --python tools/standardize/fit_hair.py -- Kuchencier
```

Outputs: `assets/local/standardized/hair/Telimia.glb` and `Kuchencier.glb`. The Kuchencier compatibility entry point `fit_kuchencier_hair.py` accepts the same optional flags without the name. Telimia removes the original outline-shell faces; Kuchencier extracts the Unity-package FBX and its authored hair base-color atlas. Both are static and retain the recorded Kestern alignment. Consult the nearby SOURCE files for texture and fit validation limits.
