# 0004 — The scratch engine renders at 128×96 natively

**Stage geometry superseded by [0009](0009-native-scratch-stage-and-run-targets.md).** The measurements below describe the former 3.75:1 reduction, not the native stage grid. The effects approximations are independent of that decision.

The engine rasterises directly at the 128×96 **stage area** — a uniform 3.75:1 reduction of the 480×360 **stage** — rather than rendering the stage at full size and downsampling for the panel. Desktop and device run identical code at identical resolution, there is no second downsample to keep in step, and the cost is 12,288 pixels per frame instead of 172,800.

*Considered options:* render internally at 480×360 and downsample on push, so that `touching color` and `touching sprite` sample at the resolution scratch-vm uses (rejected — a full-size render path whose only consumer is collision sampling, and after the revision it would still need the downsample that 0001's parity rule requires).

*Consequences:* collision is sampled on a 3.75-stage-unit lattice instead of scratch-vm's 1-unit one. A texel is ink when the costume covers the texel's **centre** — not, as this ADR first claimed, when it covers any part of it. That distinction was measured on real projects (`docs/scratch/T3-collision-divergence.md`, #27) and it flips the sign of the error:

- **Texel-centre sampling misses contact.** Walking one sprite into another at 0.05-unit steps, 128×96 reports first contact 1.10 units later than the 1-unit lattice for `Bird` → `Pipe` in Flappy Bird!, 1.65 later for `Bird` → `Ground2`, 2.10 later for `Block-S` → `Balloon1` in 打气球, and 5.20 later for `角色1` → `Balloon1`. A miss is not bounded by one texel: 5.20 is more than a texel, because neither shape's ink lands on the texels the other occupies.
- **A coverage mask would bound the error the other way.** Growing each mask one texel — what "ink if any part covered" approximates — fires 2.65 to 3.75 units *early* on the same four pairs. That is the 2.9–6.2 numbers the earlier synthetic sweep reported, and they were measured against a supersampled coverage mask, not against what the engine draws.
- **On a run**, 12 deterministic Flappy flights (9,057 `touching` queries) disagreed on 4, all misses, each on a single tick ≤ 2 ticks before a death that happened anyway. Nine 打气球 flights (8,593 queries) disagreed on 60, all misses: contact starts one to three ticks later, and where a balloon only grazes the reticle's outer ring the pop is lost. That last number is what a project edit fixes rather than a renderer one — see below. No false positive was seen on either project.
- **`touching colour`** samples only where the sprite itself is ink (it used to scan the sprite's box, which counted other sprites' pixels behind it), but it reads the frame the panel is drawn with, so it shares the panel's lattice: a texel must be ~97% the target colour to match, and a colour region under about 7.5 units across is invisible at 128×96 while a 2-unit dot matches at 480.

**The panel is the target, not a preview.** These are limits of the lattice, and they are accepted at the lattice the device has. A project is authored for the stage it runs on: at 3.75:1 art must be solid to exist at all and a collider must be a shape the lattice can resolve, so a project that reads wrong at 128×96 is edited rather than the engine raised. The corpus demos are the working examples — 打气球's reticle was four-unit strokes that dissolved into scattered texels, and thickening them to sixteen made it a solid target with its contact band back where a 480 sweep put it (`docs/scratch/T3-collision-divergence.md`, "What the demos had to change").

*Considered and rejected* when the corpus check reopened this: rendering at 480×360 and downsampling (exact for collision, 14× the pixels per frame on a Raspberry Pi), and a coverage mask that rasterises every sprite at 3.75× and box-reduces (no misses, ~0.68 ms a tick, and collision would then trust an ink rule the pixels are not drawn with). Both are ways of serving original Scratch rather than the panel.

One measurement rule follows: the oracle compares at 128×96, so trace agreement does not prove Scratch agreement; pixel goldens recorded from scratch-vm must be downsampled the same way before comparison. The measurements and both re-runnable harnesses are in `docs/scratch/T3-collision-divergence.md` (#27).

## Effects

All seven **look**s effects render, in scratch-render's order — colour and brightness as one 5×4 colour matrix, fisheye and whirl as geometry, pixelate and mosaic as raster quantisation, ghost as alpha — so `set effect` and `clear graphic effects` compose the way a project author expects.

Three of them are approximations of a shader this renderer does not have, and are named here so nobody mistakes them for parity:

- **fisheye** scales the sprite uniformly by `1 + value/100` instead of applying a radial bulge.
- **whirl** rotates the whole sprite by `value` degrees instead of twisting it about its centre.
- **pixelate** and **mosaic** share one resolution knob — the sprite is rasterised at `1 + max(pixelate, mosaic)/10` fewer pixels per side and nearest-neighbours back up. At 128×96 there is little resolution left to spend, so both read as blockiness rather than as their distinct scratch-render looks.

*Considered options:* refuse fisheye and whirl outright and report them as unimplemented (rejected — a project that sets them would render nothing of the effect at all, which is worse than a monotonic approximation on a 128×96 panel), and building a mesh/distortion pass in skia (rejected — the ticket is block coverage, and a mesh path would be the largest renderer change to date for an effect that reads as motion at this size).
