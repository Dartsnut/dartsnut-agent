# T3 — collision divergence at 128×96

Measured 2026-11-27 for #27. Harness: `collision_sweep.py` (next to this file), raw output in
`sweep.out`. skia-python 144.1, numpy 2.5.5.

The T2 costume harness (`run.sh`, `pick_set.py`, `harness.py`) is a sibling checkout of
`dartsnut-notes`, not this repo; the collision sweep beside this note is the whole T3 harness.

## What the reference actually does

Read from `scratch-render` 1.0.35 as shipped in `scratch-gui-4.0.4/node_modules/scratch-render`
(the version this app vendored):

- **`touching sprite`** → `RenderWebGL.isTouchingDrawables` (`src/RenderWebGL.js:967`) walks
  **integer stage-pixel points**, `bounds.left..right` × `bounds.bottom..top` step 1
  (`:986`), and asks each `Drawable` whether it covers the point. `Drawable.isTouchingLinear`
  ORs the four silhouette texels of the cell the point lands in, and `Silhouette.getPoint`
  is `alpha > 0` (`src/Silhouette.js:238`).
- **`touching colour`** → `RenderWebGL._isTouchingColorGpuFin`, same shape: any pixel with
  `alpha !== 0` that `colorMatches` (`:953`), tolerance 5/5/4 bits per channel (`:77`).

At 480×360 the point-lattice pitch equals the texel pitch, so the 2×2 window adds nothing
and sprite-vs-sprite touching reduces to **“do the two ink masks share a texel”, ink = any
non-zero alpha**. That is exactly what the engine does at 128×96 with coarser texels, so
the two are directly comparable: same rule, 1-unit texels vs 3.75-unit texels.

The spike renders each shape once at 8× supersample with Skia AA, reduces by box mean to
480×360 and to 128×96, thresholds `alpha > 0`, and ANDs the two ink masks over a grid of
relative offsets. Ground truth is closed-form (rect/rect, rect/circle). A `coverage ≥ 0.5`
threshold is measured alongside as a sensitivity check.

**Not measured here:** the corpus. There is no `.sb3` corpus in `dartsnut-agent` (`fd -e sb3`
finds nothing) and this ticket had no access to one, so #27's criteria “at least two corpus
projects” and “name the sprites involved” remain open. The three masks stand in for the
corpus sprites that carry the risk: `circle(d24)` ≈ breakout ball / flappy bird body,
`box(40×40)` ≈ breakout brick and paddle, `L(thick16,reach48)` ≈ flappy pipe elbow.

## Measured disagreement rate

2D offset grid, displacement of the second shape, `±N` stage units at `step` spacing,
1681 offsets per cell. Disagreement is `touching@480 ≠ touching@128`.

| pair | rule | grid | disagree | false+ | false− |
|---|---|---|---|---|---|
| circle / box | alpha>0 | ±30 / 1.5 | **20 (1.2%)** | 20 | 0 |
| circle / box | alpha>0 | ±10 / 0.5 | **0** | 0 | 0 |
| circle / L | alpha>0 | ±30 / 1.5 | **77 (4.6%)** | 77 | 0 |
| circle / L | alpha>0 | ±10 / 0.5 | **115 (6.8%)** | 115 | 0 |
| box / L | alpha>0 | ±30 / 1.5 | **29 (1.7%)** | 29 | 0 |
| box / L | alpha>0 | ±10 / 0.5 | **0** | 0 | 0 |
| circle / box | cov≥0.5 | ±30 / 1.5 | 296 (17.6%) | 0 | 296 |
| circle / L | cov≥0.5 | ±30 / 1.5 | 64 (3.8%) | 0 | 64 |
| box / L | cov≥0.5 | ±30 / 1.5 | 39 (2.3%) | 0 | 39 |

The percentages are grid artefacts as much as shape artefacts — a 1.5-unit step either
lands in the divergence band or steps over it. The number that matters is the band itself.

## The error in stage units

Probe scan along one axis at 0.05-unit steps. `first` = earliest offset where the sampler
fires; `phantom` = furthest *real gap* at which 128 still reports touching; `cov` = fraction
of offsets with genuine overlap that the sampler also reports.

| pair | axis | first@480 | first@128 | phantom | cov@480 | cov@128 (α>0) | cov@128 (≥0.5) |
|---|---|---|---|---|---|---|---|
| circle / box | x | −31.50 | −35.60 | **3.65** | 0.984 | **1.000** | 0.879 |
| circle / box | y | −31.50 | −35.60 | **3.65** | 0.984 | **1.000** | 0.879 |
| circle / box | 45° | −40.30 | −45.05 | **4.80** | 1.000 | **1.000** | 0.856 |
| circle / L | x | −48.50 | −50.60 | **3.40** | 0.989 | **1.000** | 0.928 |
| circle / L | 45° | −4.90 | −7.95 | **6.20** | 0.957 | **1.000** | 0.782 |
| box / L | x | −59.50 | −61.85 | **2.90** | 0.990 | **1.000** | 0.938 |
| box / L | 45° | −16.25 | −18.55 | **5.50** | 0.975 | **1.000** | 0.844 |

(The exact contact offsets are −32.00, −48.94, −59.50 etc.; 480's own lattice misses
tangency by up to 0.5 units, which is scratch-vm's slop, not ours.)

**128×96 reports contact 2.9–6.2 stage units before the shapes meet, bounded at 7.5.**
The bound is structural: a 128-texel is ink if *any* part of the sprite covered it, so each
shape's ink boundary can sit one texel (3.75 units) past its true edge; two shapes give
3.75 + 3.75 = 7.5. Axis-aligned approaches average ~1 texel because two independent
edges straddle the grid; a 45° approach past the L's concave corner reaches 6.2.

**It never misses a touch that 480 reports.** `cov@128 (α>0) = 1.000` on every pair and
every probe axis: of every offset where the masks genuinely overlap, 128×96 reports all
of them, while scratch-vm's own lattice reports 95.7–100.0%. This is not a
coincidence — if a 480 texel is ink for both shapes, the 128 texel containing it is too, so
the loose rule is a strict superset. **Divergence is one-sided: early hits, never misses.**

### What that means for a hitbox tuned in Scratch

- 3.75 units is 0.78% of stage width (480), 3.9% of stage height (96), and 16% of the
  diameter of a 24-unit sprite. One 128-texel.
- A clearance tuned at 480 that is **≥ 7.5 units** is provably safe; **4 units** is the
  practical tolerance on axis-aligned motion. Below that the failure mode is *contact one
  frame early*, not an impossible gap: a sprite crossing a few units per 60 fps frame
  traverses a 3.7-unit band in about one frame, and only when the authored clearance was
  already under 4 units. Whether the corpus's own clearances sit above 4 units is the
  corpus measurement that is still owed — this spike cannot answer it.
- What breaks is pixel-tight tuning: a hitbox authored with a 2-unit margin in Scratch
  reads as a hit here, and the author has no way to see why. That is the case worth a note
  in the editor copy, not a code change.

### The threshold choice is load-bearing

`alpha > 0` is the right rule and it is what `scratch-render` does. If the engine instead
thresholds at 50% coverage, every error flips sign and gets worse: `cov@128 (≥0.5)` drops to
0.78–0.94 — it **misses 6–22% of genuine overlaps** it should report — and narrow sprites
disappear entirely as they cross a texel boundary:

| bar width | @480 | @128 α>0 | @128 ≥0.5 |
|---|---|---|---|
| 0.5 units | 24 texels | 24 | **0** |
| 1.8 | 24 | 24 | **0** |
| 2.6 | 24 | 24 | **0** |
| 3.8 | 24 | 24 | 20 |
| 7.5 | 24 | 24 | 20 |

A sprite thinner than one 128-texel (3.75 units) vanishes wholesale under a majority rule.
Under `alpha > 0` a 0.5-unit hairline still owns texels at both resolutions.

## Phantom collisions across empty space

**Yes.** With `alpha > 0`, 128×96 reports touching across a real gap, smallest measured
**2.90 units** (box/L, axis-aligned) and up to **6.20 units** at 45° past a concave corner;
never more than 7.5. It also fires inside the L's notch: 115 of 1681 offsets in the ±10 grid
are touching at 128 and not at 480. No configuration in the sweep produced the reverse — a
gap that 480 bridges and 128 does not.

## `touching colour` is the worse case, and in the opposite direction

`colorMatches` allows ±7 on R/G and ±15 on B, so a texel only matches a flat colour if it is
essentially 100% that colour. A red region on white needs ≥97% fill of a texel. At 480 that
is a 2-unit dot; at 128 it is 7.5 units.

| red square, side | matching texels @480 | @128 |
|---|---|---|
| 2.0 units | 4 | **0** |
| 3.75 | 4–6 | **0** |
| 8.0 | 56–64 | 2–4 |

So `touching colour` diverges by *losing* small colour matches (a 2-unit dot is invisible to
it at 128×96), the opposite of the silhouette rule. Colour regions under ~7.5 units across
must not be relied on.

## Corpus measurement (2026-12-01)

The synthetic sweep above measured a *coverage* mask — an 8× supersample reduced by box mean.
The engine builds no such thing. `Renderer.ink_mask` draws the costume onto the lattice and
takes `alpha > 0`, and no `SamplingMode` changes that: a destination texel reports the source
pixel at its centre, not the mean of everything under it. So the shipped rule is
**texel-centre**, and its error is not the one the synthetic sweep predicted.

Harness: `docs/scratch/collision_corpus.py`. It answers every `touching (sprite)` the project
asks twice at the same state — once on the 128×96 lattice the engine ships, once on the 1-unit
lattice scratch-vm samples — and counts where they differ. Same engine, same rule, same
costumes; only the lattice changes. A third column, `coverage`, grows each mask one texel, which
is what "ink if any part was covered" would approximate.

### The band, on costumes the projects actually ship

Walking one sprite into the other at 0.05-unit steps; `first` is where that lattice first
reports contact. Positive band = 128 fires early; negative = 128 misses.

| pair | project | axis | 128 texel-centre | 128 coverage | 480 | band (centre) |
|---|---|---|---|---|---|---|
| Bird → Pipe | Flappy Bird! | x | 36.35 | 40.10 | 37.45 | **−1.10** |
| Bird → Ground2 | Flappy Bird! | y | 32.85 | 36.60 | 34.50 | **−1.65** |
| 角色1 → Balloon1 | 打气球 | y | 89.35 | 93.10 | 94.55 | **−5.20** |
| Block-S → Balloon1 | 打气球 | y | 106.30 | 110.05 | 108.40 | **−2.10** |

The coverage column reproduces the synthetic sweep's sign and roughly its size (+2.65 to +3.75
early). The centre column reverses it, and not within one texel: 角色1 → Balloon1 misses by 5.20
units, more than a texel, because neither shape's ink lands on the lattice texels the other
occupies. A miss is not bounded the way a phantom is.

### On a run

Deterministic runs with `random.seed` fixed. Flappy is driven by a start click on
`button.start2`, then a flap whenever the bird drops past a threshold (four thresholds × three
seeds). 打气球 is driven by a tap every 6, 10 or 14 ticks (three × three seeds).

| project | runs | queries | disagreements | rate | sign | what it did |
|---|---|---|---|---|---|---|
| Flappy Bird! | 12 | 9,057 | 4 | 0.04% | 4 false−, 0 false+ | each affected run disagreed on one tick ≤ 2 ticks before the death it died anyway |
| 打气球 | 9 | 8,593 | 60 | 0.70% | 60 false−, 0 false+ | contact starts one to three ticks later; where a balloon grazes the reticle's outer ring the pop is lost |

No false positive was seen on either project, in any run.

### What the demos had to change

`Flappy Bird!.sb3`, `打气球.sb3`, `beerpong2.sb3`, `打地鼠2.sb3`, `射击靶.sb3` and `三子棋（完）.sb3`
are on disk under `/Volumes/zhitai/Downloads/`; the census below is re-runnable with
`docs/scratch/small_stage_census.py`.

- **打气球** — its reticle (`角色1`, 234×180 at size 30) is a red target drawn as four-unit
  strokes. At 3.75:1 that is 0.32 texels: the rings dissolve into 37 scattered texels, the
  crosshair bar gone entirely, and a silhouette pass through the reticle keeps 62.1 of the 88.9
  units a 480 sweep walks. Thickening the strokes to sixteen (`stroke-width="4"` → `"16"` in
  `4e656778…svg`, one attribute) keeps 88.8 of 93.0 — the reticle is a solid target at 128×96
  and its contact band is where it was. Seeded 900-tick runs, score at 480 vs 128: 12/11, 9/8,
  14/13, 18/17, 17/16 before; 12/11, 9/8, 14/13, 18/18, 17/17 after. Across the nine-run matrix
  (taps every 6, 10, 14 ticks × three seeds) the disagreements fall from 60 of 8,593 queries
  (0.70%) to 17 of 8,573 (0.20%), still every one a miss and never a phantom. What remains is a
  graze: a balloon at x 64.7 whose edge clips the outer ring at 480 and is too thin to exist at
  128.
- Everything else the census found is not a 128×96 problem: `射击靶`'s board (`center/A`,
  `center/B`) and wand (`wand2`), `打地鼠2`'s wand, and `三子棋`'s game-over costumes are
  `<image>` and `<text>`, which `SVGDOM` drops at every resolution. That is #43.

## Where this landed

The *Consequences* paragraph of `docs/adr/0004-the-scratch-engine-renders-at-128x96.md` states
what the corpus measured — late hits, and misses on edge contact — and that the panel is the
target, not a preview of a 480×360 one.

## Verdict on the decision

The 128×96 decision stands, and the corpus does not reopen it. Both alternatives were priced and
both are rejected:

- **Render at 480×360** (exact for collision): 172,800 pixels per frame instead of 12,288 on a
  Raspberry Pi, and a full-size render path whose only consumer is one reporter.
- **Coverage mask** (rasterise every sprite at 3.75× and box-reduce): removes the missed-hit
  class for about 0.68 ms a tick, and gives collision a rule the pixels are not drawn with — a
  texel that is not the colour you can see would count as ink.

The premise decides it: a project is authored for the stage it runs on. At 128×96 art must be
solid to exist and a collider must be a shape the lattice can resolve; where a demo failed that,
the demo was fixed. Making the panel a preview of a 480×360 canvas would be supporting original
Scratch outright, which is not the product.

## Re-running

```sh
python3 docs/scratch/collision_sweep.py
```

Runs in ~2 s, writes the three tables above to stdout (no files touched). It needs `skia-python`
and `numpy`; the recorded run used skia-python 144.1 and numpy 2.5.5 from a scratch venv.

```sh
docs/scratch/collision_corpus.py --sb3 "…/Flappy Bird!.sb3" --start-sprite button.start2 --ticks 400
docs/scratch/collision_corpus.py --sb3 "…/打气球.sb3" --tap-every 10 --seed 2 --ticks 400
```

The corpus harness reads projects from disk and needs `pydartsnut-scratch` importable, so run it
from a venv that has it installed. `docs/scratch/small_stage_census.py PROJECT.sb3 …` prints
what each costume keeps at 128×96 — the check behind "author for the panel".

To add a shape, append to the `shapes` dict in `main()` as a list of `("rect", cx, cy, w, h)`
and `("circle", cx, cy, r)` primitives in stage units, y-up, centred on the origin; the
closed-form truth in `exact_touch` already handles both, and pairs are enumerated
automatically. Rotation is not modelled — every mask is axis-aligned, so a rotated sprite's
divergence will be worse than any number here, closer to the 45° column.
