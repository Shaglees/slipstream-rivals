# Slipstream Rivals

A canyon race for up to four players, made for [beepbopboop](https://beepbopboop.app).

Race down the canyon and take your rivals with you. The highest score wins. Bots fill the empty seats, so you can play alone too, and they get better each time you beat them all. When the last player is out, bots still flying score for a few seconds more.

- **Your ship has a hull.** Rock, bolts and bumps wear it down: it burns, then smokes, then it's over. Taking out a rival gives some back.
- **Guns** hit whoever is right in front of you. Hold them too long and they overheat.
- **Boost** shoots you ahead. It fills up when you shave a wall or trail a rival. One wall pays for about a second, then leave it or cross to the other.
- **Bump** a rival off its line, into the wall if you can. On your boost you hit harder.
- **In front, points count double,** but everyone behind can shoot at you. Fall too far back and the storm gets you.

| | Steer | Fire | Boost |
|---|---|---|---|
| Phone | drag | by itself when a rival is in front of you, or hold FIRE | flick up, or hold BOOST |
| Keyboard | left and right, or A and D | space | up, W or shift |

## Files

- `game/race.js`: the rules. The canyon, how a ship flies, what hurts it, guns, bumps, points, and how bots decide. No drawing and no network, so it can be tested on its own.
- `game/index.html`: the race as you play it: controls, the room with the others, the score, and the flat drawing. Plain JavaScript, no build step.
- `game/look.js`: draws the same race in 3D. It only draws, it never changes the race.
- `game/three.js`: the parts of [three.js](https://threejs.org) 0.188 that `look.js` uses, in one file. Its MIT licence is in `game/three.LICENSE.txt`.
- `game/multiplayer.js`: beepbopboop's multiplayer library.
- `beepbopboop.json`: tells beepbopboop whose game this is and how to show it.
- `.github/`: the job that submits each new version to beepbopboop.

## Try it on your computer

```sh
python3 -m http.server 8000 --directory game
```

Open `http://localhost:8000` in two tabs and they find each other.

## A new version

Push a change to `game/` or `beepbopboop.json` on `main`, and the **Submit to beepbopboop** job sends it in. The run's page says how it ended:

- **Live:** the checks passed and players have it. This needs **Updates go live by themselves** ticked on the game's review page.
- **Waiting for a person:** the checks passed, but somebody has to approve it first. That is always so for another name, description, category, rating or picture, for a kind of warning the live version didn't have, and while a player's report on the game is open.
- **Failed:** the run says why, and players keep the old version.

The job signs in with a beepbopboop token from the account that owns the game. Make one under **Agent tokens** in beepbopboop's Settings and save it in this repo's Actions secrets as `BEEPBOPBOOP_TOKEN`. Never put it in a file: this repo is public. To run the job without a push, choose **Run workflow** on its page under **Actions**.

## How the players stay together

- Everyone builds the same canyon from one number, and the host moves one pace line down it. A ship sends only how far left or right it is, and how far ahead of that line or behind it.
- **Bumps:** each browser throws only its own ship, and tells the other how hard, in case the other didn't see it.
- **Bolts:** the one who fires says who was hit, because that is where they aimed. A bot's bolts are judged by the player they fly at.
- **Bots** are flown by the host, by the same rules as everyone.

## The 3D look

Twelve techniques, each with its own switch in `K` in `look.js`: procedural noise, normal maps, a roughness map, ambient occlusion, an HDR sky, soft shadows, a planar reflection, subsurface scattering, particles, volumetric light, motion blur and a color grade. Every texture is made in a shader when the game opens, so there are no pictures to download.

The drawing starts sharp and steps down when a device can't keep up. Without 3D graphics, or when it stays too slow, the game goes back to its flat drawing, with the same race. People who ask their device for less motion get no motion blur.

To see one technique's share, set its switch to 0. To force a version while testing, set `window.slipLook` before the game loads: `{ "flat": true }`, or `{ "level": 0 }` (fastest) to `{ "level": 3 }` (sharpest).
