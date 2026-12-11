# AniCharacter Studio

AniCharacter Studio is a browser-based editor for creating and customizing 3D anime characters. Choose a body and face, edit proportions, facial features, paint, hair and pose, or import a model of your own. Save your cast as a project and export characters as GLB or VRM.

## Build and run

With Node.js 24 and pnpm 11 installed, run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

Open [the local editor](http://127.0.0.1:4163). The build also produces `output/AniCharacter Studio.zip`. To use the portable edition, extract the ZIP and open `AniCharacter.html` from the extracted folder.

Run `pnpm test` to verify the source. Tests that depend on optional local character models skip when those models are absent.

## Bundled assets

The portable edition includes the built-in body and face presets, the Girush Young Warrior starter and the offline anime facial-landmark model. Asset terms and credits are documented alongside each asset.

- [Character bases](docs/open-assets.md)
- [Girush Young Warrior](assets/girush/SOURCE.md)
- [Anime landmark model and runtime](assets/anime-landmarks/SOURCE.md)
- Archived starters ([Amarillo](assets/amarillo/README.md), [Eden](assets/open/SOURCE.md), [Hiyori](assets/hiyori/SOURCE.md))
