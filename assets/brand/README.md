# Brand assets

`WayToFinish_logo.png` is the original logo, on white, at 238 × 210 px. The web and admin `public/`
folders hold versions made from it:

| File | What it is |
| --- | --- |
| `logo.png` | The logo with the white made transparent. Solid colours stay fully opaque, and only near-white pixels fade out, with edges un-mixed from white so no pale fringe remains. The empty margin is trimmed. It is served at `https://waytofinish.com/logo.png`, which also works as the Google Chat app avatar |
| `favicon.ico` | 16, 32 and 48 px |
| `favicon-32.png`, `icon-192.png`, `icon-512.png` | Square, transparent |
| `apple-touch-icon.png` | 180 px on the light page colour. iOS fills transparency with black, so this one is opaque |

The source is small, so `icon-512.png` is scaled up and slightly soft. A larger original, 1024 px or
more, or an SVG, would make it crisp. Regenerate the set from it when you have one.
