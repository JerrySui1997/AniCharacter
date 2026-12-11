# Reference fitting research

| Tool or research | Finding | Decision for AniCharacter |
| --- | --- | --- |
| KeenTools FaceBuilder | FaceBuilder supports single-image head fitting and sets of photos. Its expression option accommodates differences between photographs. | Accept one picture immediately. Recommend similar neutral expressions because the current fit adjusts identity dials. [KeenTools FaceBuilder workflow](https://keentools.io/news/2024-1-2) |
| Epic MetaHuman Identity | Each promoted frame has its own markers. Epic recommends starting with the front and adding targeted markers in extra frames when a particular feature fits poorly. | Keep corrections per picture, let the artist omit obscured points, and ask for a profile when depth is missing. [Epic marker workflow](https://dev.epicgames.com/documentation/en-us/metahuman/metahuman-identity-asset) |
| Live2D Cubism | The drawn head, eyes, nose and mouth can have individually authored deformation across face angles. | Treat different drawings as approximate observations of one head. Let the artist review the rendered face from the reference angle. [Live2D facial movement tutorial](https://docs.live2d.com/en/cubism-editor-tutorials/xy/) |
| Anime Face Detector | The available HRNetV2 anime landmark model predicts 28 points per face. This offers a learned alternative for landmark initialization. | The shipped offline editor uses local edge and darkness searches around standard-head landmarks. A learned initializer would need evaluation on the target artwork, particularly profiles. [Anime landmark model card](https://huggingface.co/hysts/anime-face-detector-hrnetv2) |

These sources informed the workflow. They do not establish a likeness benchmark for AniCharacter.
