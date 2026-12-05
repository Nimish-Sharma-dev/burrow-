# Pet packs

A pet pack is a folder with a `manifest.json` and its images. Put it in the pets folder
(Burrow > Pet > Open pets folder) and press Reload. No restart is needed.

## States

The app knows these fixed names. A pack can supply any of them. Anything missing makes the pet bounce in place using the idle image, so a pack never breaks the app. Only `idle` is required.

`idle` `wave` `sleep` `walk` `typing` `nudge` `listening` `celebrate` `confused` `snack`

Your partner's remote commands (Part 6) use these names, so each of you can use a different pet.

## manifest.json

```json
{
  "format": 1,
  "id": "my-pet",
  "name": "My Pet",
  "author": "You",
  "referenceHeight": 332,
  "states": {
    "idle": {
      "image": "img/idle.png",
      "size": [289, 332],
      "feet": [144, 327],
      "motion": "breathe",
      "effects": []
    },
    "sleep": {
      "image": "img/sleep.png",
      "size": [342, 233],
      "feet": [171, 228],
      "motion": "sleep",
      "effects": [
        { "image": "img/zzz.png", "x": 200, "y": -30, "w": 60, "h": 50, "anim": "zzz", "delay": 0 }
      ]
    }
  }
}
```

| Field | Meaning |
|---|---|
| `referenceHeight` | Height in px of the idle image. All states are scaled by the same factor, so keep your images at one consistent scale. |
| `image` | Transparent PNG, WebP, GIF or SVG, relative to the manifest. |
| `size` | `[width, height]` of that image in px. |
| `feet` | `[x, y]` in px inside the image where the pet touches the ground. The shadow and the walking position use it. |
| `motion` | How the pose moves. See below. Optional. |
| `facing` | `"right"` (default) or `"left"`: which way the pose looks. Walking mirrors it when needed. |
| `effects` | Optional extra layers (sparkles, notes, zzz) placed at `x`,`y` (px from the image's top-left, may be negative). |

### Motions

`breathe` `sleep` `bounce` `cheer` `run` `type` `peek` `sway` `party` `tilt` `chew` `none`

### Effect animations

`pop` `bob` `zzz` `note` `rise` `twinkle` `streak` `dust`

## Better quality

The default hamster was cut from one low-resolution sheet, so it looks soft when large. A pack with higher-resolution images (512 px tall or more, transparent background) will look sharper. The same manifest works unchanged.
