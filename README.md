# Slipstream Rivals

A canyon race for up to four players, made for [beepbopboop](https://beepbopboop.app).

Everyone flies the same canyon. Shave past a wall, or line up with a rival, and your multiplier climbs. Touch the rock once and you're out. The highest score wins. Bots fill the empty seats, so you can play alone too.

- **Phone:** drag to steer, or hold the arrows at the bottom.
- **Keyboard:** left and right, or A and D. Space starts.

## Files

- `game/index.html`: the race, the rules, the score and the flat drawing. Plain JavaScript, no build step.
- `game/look.js`: draws the same race in 3D. It only draws, it never changes the race.
- `game/three.js`: the parts of [three.js](https://threejs.org) 0.188 that `look.js` uses, in one file. Its MIT licence is in `game/three.LICENSE.txt`.
- `game/multiplayer.js`: beepbopboop's multiplayer library.
- `beepbopboop.json`: tells beepbopboop whose game this is and how to show it.

## Try it on your computer

```sh
python3 -m http.server 8000 --directory game
```

Open `http://localhost:8000` in two tabs and they find each other.

## The 3D look

Twelve techniques, each with its own switch in `K` in `look.js`: procedural noise, normal maps, a roughness map, ambient occlusion, an HDR sky, soft shadows, a planar reflection, subsurface scattering, particles, volumetric light, motion blur and a color grade. Every texture is made in a shader when the game opens, so there are no pictures to download.

The drawing starts sharp and steps down when a device can't keep up. Without 3D graphics, or when it stays too slow, the game goes back to its flat drawing, with the same race. People who ask their device for less motion get no motion blur.

To see one technique's share, set its switch to 0. To force a version while testing, set `window.slipLook` before the game loads: `{ "flat": true }`, or `{ "level": 0 }` (fastest) to `{ "level": 3 }` (sharpest).
