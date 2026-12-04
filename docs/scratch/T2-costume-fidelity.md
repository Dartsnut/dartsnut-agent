# T2 — Costume fidelity through `skia.SVGDOM` on real costumes

Issue #26. Measures what `skia-python` 144.1's `SVGDOM` actually draws versus the browser that
`scratch-render` uses, on real costumes from published projects. Skia rasteriser vs Blink, not
Skia vs the SVG spec.

The harness scripts this note re-runs — `run.sh`, `pick_set.py`, `harness.py`, `attribute.py`,
`montage.py` and the `T2-costume-fidelity/` folder — are not in this repo: they live in a sibling
checkout of `dartsnut-notes`, under `scratch-engine/`.

## Sources

**Real costumes: 20 SVGs, all downloaded from `assets.scratch.mit.edu`, no fallback needed.**
The project-JSON endpoint (`projects.scratch.mit.edu/<id>`) refuses anonymous reads, but
`api.scratch.mit.edu/projects/<id>` hands out a `project_token`, and `<id>?token=<token>` returns
the full `project.json`, so asset hashes came from the projects themselves rather than a guess.
Pool was 159 SVG costume entries (152 distinct files; a few recur across the two "Art" projects).
20 were picked greedily to cover the feature set that occurs:

| project | title | SVGs in pool |
|---|---|---|
| 10128407 | Paper Minecraft v11.7 (griffpatch) | 31 |
| 736723892 | Piano - Interactive Art | 65 |
| 216961963 | "  Art" | 9 |
| 541108581 | Art. | 48 |

**Synthetic costumes: 6.** Used only for features the real pool never contained — `<clipPath>`,
`<mask>`, `<pattern>`, `<use>`, `<filter>`, `<style>` CSS, and a `<text>` case with all three
Scratch font families. A screen of **all 159 costume entries** in those four projects (not just the
sample) found exactly three features in use:

| feature | entries using it |
|---|---|
| `stroke-width="0"` beside a real stroke colour | 68 (43%) |
| `<image>` (embedded raster) | 57 (36%) |
| `<text>` | 29 (18%) |
| `<clipPath>`, `<mask>`, `<pattern>`, `<use>`, `<filter>`, `<style>`, `<line>`, non-empty `<stroke-dasharray>`, `<foreignObject>` | 0 |

Renderer under test: `skia-python` 144.1, numpy 2.5.5, natural size (root `width`/`height`),
`Surface(w, h)` N32-premul, `canvas.clear(TRANSPARENT)`, `dom.render(canvas)`.
Reference: Chrome 158 headless (`--force-device-scale-factor=1`, transparent background,
`--screenshot` at the same natural size, SVG loaded as a document). Second opinion:
`rsvg-convert` 2.63.2, used to confirm that a gap is Skia's and not "non-browser renderers in
general" — it renders embedded images and text where Skia does not.

`natural size` is the root `width`/`height`; all 20 real costumes declare fractional sizes
(55.13423 × 43.12645), so every render is rounded to whole pixels. `setContainerSize` is a no-op
for a root with fixed `width`/`height` — it does not scale the drawing, only fills in the size for
percentage-sized roots.

Metric: pixels whose max channel delta exceeds 8/255 after compositing both renders over white.
`diff` below is that percentage. "Ablation" removes one feature from the *browser's* input and
re-renders; if the diff collapses, that feature is what Skia dropped.

## Results — 20 real costumes

| costume | project | features used | verdict | detail |
|---|---|---|---|---|
| Splash-1b bak `159f0ffd` | 10128407 | 10× `<image>`, flatten groups | **broken** | 97.9% → 2.6% when the browser also drops images: the splash artwork *is* ten embedded rasters. |
| YouTube `1d67c2cd` | 10128407 | paths, empty `stroke-dasharray`, group transform, opacity | minor | No element missing. 11.3% of a 103×29 costume differ, max delta 51, all on 1px-wide glyph edges — Blink and Skia rasterise the same path to different sub-pixels. |
| costume3 `404913c5` | 736723892 | linear + radial gradient, group transform, `stroke-width="0"` | **broken** | 13.9% → 5.8% with strokes stripped from both (Chrome's render unchanged by the same strip, 0.00%): Skia strokes paths whose group says zero width. |
| Spl1b-New Game `6d024968` | 10128407 | 2× `<image>`, paths | **broken** | 97.0% → 0.0% without images. Button plate is a raster, so the button is a blank rectangle. |
| Luna `714d6bc5` | 216961963 | linear gradient, group transform | minor | 1.4%, edge antialiasing only. |
| costume4 `76e088c0` | 736723892 | linear + radial gradient, `stroke-width="0"` | **broken** | 13.0% → 3.0% without strokes; the gradient itself is correct, Skia adds a pale 1px outline. |
| Titulo `79cb7136` | 216961963 | linear + radial gradient, `<text>` | **broken** | 1.33% → 0.35% without browser text: the title is `<text>` and contributes nothing. Few pixels, whole wordmark gone. |
| white musuem background `7abf7caa` | 541108581 | `<image>` photo, `<text>` "Art.", paths | **broken** | 46.8% → 1.9% without the image; the photo backdrop and the wordmark both vanish, the drawn artwork is correct. |
| Circulo `7c4e6915` | 216961963 | linear gradient | minor | 1.1%, antialiasing only. |
| Splash-1b `842030c6` | 10128407 | 2× `<image>`, paths | **broken** | 98.5% → 2.4%; residual is edge AA, the artwork itself is two dropped rasters. |
| Logo `855791d9` | 216961963 | linear gradient, paths | correct | 0.00%. |
| costume1 `8e99d020` | 736723892 | linear + radial gradient, `stroke-width="0"`, opacity | **broken** | 13.0% → 2.2% without strokes (Chrome Δ 0.00%): zero-width strokes drawn as 1px hairlines. |
| Spl1b-Help `8ea63e7a` | 10128407 | 2× `<image>` | **broken** | 97.8% → 0.0%. |
| Globo `934cb0b8` | 216961963 | linear + radial gradient | correct | 0.35%, AA only. |
| backdrop2 `adb4eced` | 736723892 | linear gradient, `<text>`, `stroke-width="0"` | **broken** | 2.2% → 1.0% without browser text: the "SEA SNAKE PIANO" wordmark is `<text>`, absent. |
| costume2 `c0d316c1` | 736723892 | linear + radial gradient, `stroke-width="0"` | **broken** | 14.2% → 6.6% without strokes. |
| costume1 `c9594c1c` | 541108581 | linear gradient, `stroke-width="0"` (inert) | correct | 0.00% — this file's zero-width strokes sit on paths with `stroke="none"`, so nothing shows. |
| Sombrilla `d7000270` | 216961963 | linear gradient | correct | 0.00%. |
| Spl1b-Load Game `e69656d3` | 10128407 | 2× `<image>` | **broken** | 96.8% → 0.0%. |
| Spl1b-Example Worlds `f17a160d` | 10128407 | 2× `<image>` | **broken** | 95.4% → 0.0%. |

Ten of twenty are broken, and the two causes are `<image>` (7 costumes) and `<text>` (3). What
Skia *does* get right in this set is the part I expected to be fragile: radial and linear
gradients with `objectBoundingBox`/`userSpaceOnUse` units and `spreadMethod`, group transforms and
rotations, opacity, `fill-rule`, and hairline path geometry.

## Results — 6 synthetic costumes and micro-probes

| case | features | verdict | detail |
|---|---|---|---|
| `s1-clip-transform` | `<clipPath>`, rotated group, two rects | correct | 0.00% — pixel-identical. |
| `s2-filter-blur` | `feGaussianBlur`, `feDropShadow` | **broken** (partial) | Blur matches (identical 48px transition width); `feDropShadow` is silently absent. |
| `s3-text-fonts` | 3 `<text>` runs, 3 Scratch font families, bold, `text-anchor` | **broken** | 0 of 60 text pixels drawn — not a font substitution, no glyphs at all. |
| `s4-embedded-image` | `<image>` data URI, rotate, opacity | **broken** | 0 pixels. Also 0 for `href=` (SVG2) and for a plain file-path `href`: `<image>` is unimplemented, not mis-parsed. |
| `s5-mask-pattern-opacity` | `<mask>`, `<pattern>`, linear gradient, dash/join/cap, opacity | correct | 0.00%. |
| `s6-style-css` | `<style>` class selectors | **broken** | Class rules ignored; fills fall back to black. |

Micro-probes (isolated, one feature each): `<use>`/`xlink:href` → correct. `stroke-dasharray` →
correct on `<path>`, `<rect>`, `<circle>`; **ignored on `<line>`** (solid line drawn). Gradient with
`spreadMethod="reflect"` → correct. `stroke-width="0"` → Skia draws a 1px stroke where Chrome draws
none (88 vs 0 red pixels on a 100×60 probe), and it does so under `transform="scale()"` too.
`skia.SVGDOM.MakeFromStream` accepts only a stream: there is no overload or setter that takes a
`FontMgr`, so `<text>` cannot be enabled by configuration.

## Failure modes, ranked by what will actually hit projects

1. **`<image>` is dropped silently — 57 of the 159 entries screened (36%), 7 of the 20 rendered.**
   Every splash screen and backdrop in the sample is an embedded raster; Skia draws nothing *and
   reports nothing*, so this cannot be caught at render time the way an error can. Worst case is a
   sprite that is present in the scene tree and invisible on screen. Independently confirmed:
   `rsvg-convert` matches Chrome to 0.00% on the same files.
2. **`<text>` is not rendered at all — 29 of 159 (18%), 3 of 20 rendered.** Not a font-substitution
   difference: zero glyphs. `scratch-paint` exports the text tool as `<text>` — the sampled elements
   carry paper.js's `font-family`/`text-anchor`/`mix-blend-mode` signature — so every text label in
   every project is affected. (Scratch's own fonts — Sans Serif, Serif, Handwriting, Marker, Curly,
   Pixel, Scratch — are not reachable through `SVGDOM` at all.)
3. **`stroke-width="0"` is drawn as a 1px stroke — 68 of 159 (43%), 6 of 20 rendered.** `scratch-paint`
   emits `stroke-width="0"` beside a real `stroke` colour on nearly every shape, so this is
   *systematic*: ~13% of pixels on the small costumes measured, every shape gaining a faint outline
   in its stroke colour. Cheap to fix (rewrite to `stroke="none"`), expensive to notice.
4. **Blink and Skia rasterise identical path geometry ~1px apart.** Present in 20/20 costumes, up to
   11% of pixels on a tiny high-contrast costume, max delta ~50/255. Cosmetic, unavoidable, and
   invisible at the 128×96 stage area — the one difference that does *not* need fixing.
5. **`<style>` CSS class selectors are ignored — 0 of 159.** Only bites SVGs that did not round-trip
   through `scratch-paint`. Any costume whose colours live in a `<style>` block renders black.
6. **`feDropShadow` is dropped — 0 of 159.** `feGaussianBlur` works, so filters are partially
   implemented, which makes the failure quiet when it does occur.
7. **`stroke-dasharray` is ignored on `<line>` — 0 of 159.** Works on paths, rects and circles;
   `scratch-paint` never emits `<line>`, so this is theoretical.

Two measurements that change what the implementation must do, independent of the limit list:
`skia-python` 144.1 does not bind `SkParagraph` (`skia.ParagraphBuilder` absent), so text must be laid
out by hand with `skia.Font.measureText` + `TextBlob`; and `skia.Typeface.MakeFromName` returns
Helvetica for *any* name, including `"Scratch"`, so faces must be loaded from bundled files with
`MakeFromFile`, never by family name.

## Consequence for ADR-0001

The rasteriser choice survives — Skia is the only one of the candidates that draws gradients, clip
paths, masks, patterns and blurs correctly (and `cairosvg`'s Windows problem still stands). What does
not survive is reading the ADR as "hand the SVG to `SVGDOM` and blit the result": that pipeline loses
the picture on 10 of 20 real costumes. The decision stands only with a pre-pass that implements
`<image>` and `<text>` outside `SVGDOM` and neutralises zero-width strokes. That pre-pass is the
difference between an afternoon and a week of work, and it should be priced before the editor depends
on it.

## Where this landed

The *Consequences* clause of `docs/adr/0001-scratch-runs-on-a-shared-python-engine.md` now carries
this measurement with the real pool and the synthetic probes kept apart, `<style>` and
`feDropShadow` named as unsupported; this note is the evidence behind it.

## Re-running the comparison

```
cd dartsnut-notes/scratch-engine/T2-costume-fidelity && ./run.sh
```

`PY=/path/to/python` overrides the interpreter (needs `skia-python` + `numpy`); the script is
`run.sh` → `pick_set.py` (re-downloads the 20 costumes by project id and token, keeps them out of the
repo; delete `costumes/` to force a refetch) → `harness.py render` (Skia, Chrome, rsvg at natural
size) → `harness.py compare` → `attribute.py` (per-costume ablation) → `montage.py` (browser | skia |
amplified diff, one sheet per costume in `out/`). Runs in about 40 seconds once `costumes/` exists, ~90 s cold. A Skia upgrade is
checked by re-running and reading the `attribute.py` table: the numbers that must not move are
`img=…` costumes going to `noimg=0.0`, text costumes going to `notext≈0`, and the four `s0=1`
gradient costumes staying under 3% with `nostroke`/`chromeΔ=0.0`.

## Engine pre-pass rerun (#43)

`costume_fidelity.py` pins the 20 original asset IDs and checks the downloaded
bytes against those IDs. It renders each costume with the engine pre-pass and
Chrome at the engine's natural raster dimensions. It then centers the costume
on the engine's 128×96 stage at 100% size, reducing only costumes that would
clip. Black and white test backgrounds expose both light and dark art.

Run from the repo root with the engine and its dependencies installed in the
chosen Python environment. Pass `--costumes DIR` to use an offline copy of the
same SVGs.

```sh
python docs/scratch/costume_fidelity.py --chrome /path/to/chrome
```

Run on macOS with the packaged `pydartsnut-scratch` 0.4.0 wheel, Skia 144.1,
and Chrome 158.0.8127.91. At natural size, the differing-pixel share was
0.00–14.99% (maximum RGB channel delta >8/255 after compositing over white).
The largest difference was `Spl1b-Example Worlds` (`f17a160d`, 174×35),
whose image contributed 5,722 pixels in Chrome and 5,759 in the engine.
The threshold measures differences without treating pixel identity as a gate.

| Feature | Costumes | Chrome pixels | Engine pixels | 128×96 pixels |
|---|---:|---:|---:|---:|
| Embedded image | 7 | 5,722–192,973 | 5,759–193,592 | 440–11,577 |
| Text | 3 | 1,759–3,237 | 2,170–4,101 | 151–162 |

Feature counts measure pixels changed by removing the feature, using the same
8/255 threshold. All 20 costumes and all measured features remained visible
on stage. A transformed zero-width stroke produced the same engine pixels as
`stroke="none"`. No costume warnings were emitted for this sample.

The engine accepts embedded image data and exact archive member references.
Its costume tests cover missing and external references, including local paths.
Remaining renderer limits include system-font substitution, group opacity
applied per element rather than as an isolated composite, clipping and filters
on pre-pass elements, incomplete blend modes and nested `tspan` layout, and
ignored `<style>` rules with a warning. The sample establishes feature visibility
on this host. Font metrics and small-stage readability still depend on the art,
scale, and fonts available on the target system.
