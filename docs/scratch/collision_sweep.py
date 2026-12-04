"""T3: how far does `touching` diverge at 128x96 from scratch-vm's 480x360 sampling?

Reference semantics, read from scratch-render 1.0.35 (scratch-gui 4.0.4):

  * `touching sprite` -> RenderWebGL.isTouchingDrawables: walks integer stage-pixel
    points (bounds.left..right, bottom..top, step 1) and asks each Drawable whether
    it covers the point. Drawable.isTouchingLinear ORs the four silhouette texels of
    the cell the point lands in, and Silhouette.getPoint is `alpha > 0`.
    => a texel is ink iff its silhouette alpha is non-zero; the point lattice pitch
       equals the texel pitch (1 stage unit at 480x360), so the 2x2 window adds
       nothing and the test reduces to "do the two ink masks share a texel".
  * `touching color` -> RenderWebGL._isTouchingColorGpuFin: same, alpha != 0.

So: render each shape once at 8x supersample, reduce to 480x360 and 128x96 texels,
ink = alpha > 0 (plus a coverage >= 0.5 variant as a sensitivity check), and ask
whether any texel is ink in both. Ground truth is the closed-form geometry.

Run:  python3 collision_sweep.py   (needs skia-python and numpy; runs in ~2 s, writes nothing)
"""
import itertools

import numpy as np
import skia

STAGE_W = 480.0
RATIO = STAGE_W / 128.0          # 3.75 stage units per 128x96 texel
SSAA = 8                         # supersample px per stage unit -> 480 texel is 8 px
CANVAS = 1920                    # 240 stage units square: 240 480-texels, 64 128-texels
BLK480 = SSAA                    # 8 px
BLK128 = int(SSAA * RATIO)       # 30 px
assert CANVAS % BLK480 == 0 and CANVAS % BLK128 == 0
TEXEL_PER_UNIT = {"480": 1.0, "128": 1.0 / RATIO}


# ---------------------------------------------------------------- shapes
# Each shape is a list of primitives in stage units, y-up, centred on the origin.
def shape_circle(r):
    return [("circle", 0.0, 0.0, r)]


def shape_box(w, h):
    return [("rect", 0.0, 0.0, w, h)]


def shape_l(thick, reach):
    """Pipe elbow, bounding box centred on the origin: foot along +x, riser along +y."""
    q = (reach - thick) / 2.0
    return [
        ("rect", q, -q, reach, thick),      # foot:  x in [-q, q+thick], y in [-q, -q+thick]
        ("rect", -q, q, thick, reach),      # riser: x in [-q, -q+thick], y in [-q, q+thick]
    ]


def render_ssaa(shp):
    """Antialiased coverage (float 0..1) of the shape on the SSAA canvas."""
    surf = skia.Surface(CANVAS, CANVAS)
    canvas = surf.getCanvas()
    canvas.clear(skia.ColorTRANSPARENT)
    paint = skia.Paint(AntiAlias=True, Color=skia.ColorWHITE)
    path = skia.Path()
    c = CANVAS / 2.0
    for s in shp:
        if s[0] == "circle":
            _, cx, cy, r = s
            path.addCircle(c + cx * SSAA, c - cy * SSAA, r * SSAA)
        else:
            _, cx, cy, w, h = s
            path.addRect(skia.Rect.MakeXYWH(
                c + (cx - w / 2) * SSAA, c - (cy + h / 2) * SSAA, w * SSAA, h * SSAA))
    canvas.drawPath(path, paint)
    return surf.makeImageSnapshot().toarray()[..., 3].astype(np.float32) / 255.0


def block_mean(cov, blk):
    n = cov.shape[0] // blk
    return cov.reshape(n, blk, n, blk).mean(axis=(1, 3))


class Sprite:
    def __init__(self, name, shp):
        self.name = name
        self.shp = shp
        cov = render_ssaa(shp)
        c480, c128 = block_mean(cov, BLK480), block_mean(cov, BLK128)
        self.ink = {
            ("480", "loose"): np.round(c480 * 255).astype(np.uint8) > 0,
            ("128", "loose"): np.round(c128 * 255).astype(np.uint8) > 0,
            ("480", "strict"): np.round(c480 * 255).astype(np.uint8) >= 128,
            ("128", "strict"): c128 >= 0.5,
        }


def overlap(sa, sb, dy, dx):
    """True if any texel is set in both, with sb displaced by (dy, dx) texels.

    Explicit slicing rather than np.roll: a rolled mask wraps and reports phantom
    hits between opposite corners of the canvas.
    """
    h, w = sa.shape
    y0, y1 = max(0, dy), min(h, h + dy)
    x0, x1 = max(0, dx), min(w, w + dx)
    if y0 >= y1 or x0 >= x1:
        return False
    return bool((sa[y0:y1, x0:x1] & sb[y0 - dy:y1 - dy, x0 - dx:x1 - dx]).any())


def touching(a, b, dx, dy, rule):
    """(touching at 480, touching at 128) for b displaced by (dx, dy) stage units."""
    out = []
    for res in ("480", "128"):
        k = TEXEL_PER_UNIT[res]
        # stage +y is up; array rows run down
        out.append(overlap(a.ink[(res, rule)], b.ink[(res, rule)],
                           int(round(-dy * k)), int(round(dx * k))))
    return out[0], out[1]


# ---------------------------------------------------------------- ground truth
def _rect_circle(cx, cy, hw, hh, px, py, r):
    qx, qy = max(abs(px - cx) - hw, 0.0), max(abs(py - cy) - hh, 0.0)
    return qx * qx + qy * qy <= r * r


def exact_touch(sa, sb, dx, dy):
    """Closed-form touching test on the axis-aligned primitives."""
    for pa in sa:
        for pb in sb:
            if pa[0] == "circle" and pb[0] == "circle":
                d = ((pa[1] - pb[1] - dx) ** 2 + (pa[2] - pb[2] - dy) ** 2) ** 0.5
                if d <= pa[3] + pb[3]:
                    return True
            elif pa[0] == "circle":
                if _rect_circle(pb[1] + dx, pb[2] + dy, pb[3] / 2, pb[4] / 2,
                                pa[1], pa[2], pa[3]):
                    return True
            elif pb[0] == "circle":
                if _rect_circle(pa[1], pa[2], pa[3] / 2, pa[4] / 2,
                                pb[1] + dx, pb[2] + dy, pb[3]):
                    return True
            elif (abs(pa[1] - pb[1] - dx) * 2 <= pa[3] + pb[3]
                  and abs(pa[2] - pb[2] - dy) * 2 <= pa[4] + pb[4]):
                return True
    return False


def displace(axis, t):
    return {"x": (t, 0.0), "y": (0.0, t), "xy": (t * 0.7071067811865476,
                                                 t * 0.7071067811865476)}[axis]


def contact(a, b, axis):
    """Offset along `axis` at which exact geometry first touches, by bisection."""
    def at(t):
        dx, dy = displace(axis, t)
        return exact_touch(a.shp, b.shp, dx, dy)

    # Centred shapes overlap at offset 0 and are separated far to the left of the
    # origin, so the negative side gives the approach crossing.
    lo, hi = -300.0, 0.0
    assert not at(lo) and at(hi), (a.name, b.name, axis)
    for _ in range(60):
        mid = (lo + hi) / 2
        if at(mid):
            hi = mid
        else:
            lo = mid
    return hi


def crossing(touch, truth, margin=30.0):
    """Offset at which the sampled predicate first fires near `truth`."""
    lo, hi = truth - margin, truth + margin
    assert not touch(lo) and touch(hi), truth
    for _ in range(30):
        mid = (lo + hi) / 2
        if touch(mid):
            hi = mid
        else:
            lo = mid
    return hi


# ---------------------------------------------------------------- sweeps
def grid_sweep(a, b, rule, span, step):
    vals = np.arange(-span, span + 1e-9, step)
    tot = dis = fp = fn = 0
    for dx in vals:
        for dy in vals:
            t480, t128 = touching(a, b, dx, dy, rule)
            tot += 1
            if t480 != t128:
                dis += 1
                fp += t128 and not t480
                fn += t480 and not t128
    return dis, tot, fp, fn


def main():
    shapes = {
        "circle(d24)": shape_circle(12.0),
        "box(40x40)": shape_box(40.0, 40.0),
        "L(thick16,reach48)": shape_l(16.0, 48.0),
    }
    sprites = {k: Sprite(k, v) for k, v in shapes.items()}
    pairs = list(itertools.combinations(sprites, 2))

    print("== agreement on a 2D offset grid (displacement of pair[1], stage units) ==")
    print(f"{'pair':46s} {'rule':6s} {'grid':12s} {'disagree':>11s} {'false+':>7s} {'false-':>7s}")
    for p in pairs:
        a, b = sprites[p[0]], sprites[p[1]]
        for rule in ("loose", "strict"):
            for span, step in ((30.0, 1.5), (10.0, 0.5)):
                dis, tot, fp, fn = grid_sweep(a, b, rule, span, step)
                print(f"{p[0][:22]:23s}{p[1][:22]:23s} {rule:6s} "
                      f"+-{span:<4.0f}/{step:<7.2f} {dis:5d}/{tot:<5d} {fp:7d} {fn:7d}")

    print()
    print("== probe scan along an axis: 0.05-unit steps, displacement of pair[1] ==")
    print("   phantom = furthest real gap (probe units) at which 128 still reports touching")
    print("   cov     = fraction of offsets with real overlap that the sampler also reports")
    print(f"{'pair':46s} {'axis':4s} {'first480':>9s} {'first128':>9s} {'phantom128':>11s} "
          f"{'cov480':>7s} {'cov128lo':>9s} {'cov128st':>9s}")
    for p in pairs:
        a, b = sprites[p[0]], sprites[p[1]]
        for axis in ("x", "y", "xy"):
            ts = np.arange(-140.0, 140.0, 0.05)
            truth = np.array([exact_touch(a.shp, b.shp, *displace(axis, t)) for t in ts])
            t480 = np.array([touching(a, b, *displace(axis, t), "loose")[0] for t in ts])
            t128lo = np.array([touching(a, b, *displace(axis, t), "loose")[1] for t in ts])
            t128st = np.array([touching(a, b, *displace(axis, t), "strict")[1] for t in ts])
            true_ts = ts[truth]
            clear = np.abs(ts[:, None] - true_ts[None, :]).min(axis=1)
            phantom = float(clear[~truth & t128lo].max()) if (~truth & t128lo).any() else 0.0

            def cov(m):
                return float((truth & m).sum()) / truth.sum()

            def first(m):
                return f"{ts[m].min():9.2f}" if m.any() else f"{'--':>9s}"

            print(f"{p[0][:22]:23s}{p[1][:22]:23s} {axis:4s} {first(t480)} {first(t128lo)} "
                  f"{phantom:11.2f} {cov(t480):7.3f} {cov(t128lo):9.3f} {cov(t128st):9.3f}")


def thin_strokes():
    """Narrowest stroke that survives each sampling rule: the hairline case ADR-0004 names."""
    print()
    print("== a vertical bar of width w: texels it owns at 128x96 ==")
    print(f"{'w (units)':>10s} {'w(pixels)':>10s} {'loose':>7s} {'strict':>7s}")
    for w in (0.5, 0.9, 1.4, 1.8, 1.9, 2.6, 3.8, 7.5):
        sp = Sprite("bar", shape_box(w, 40.0))
        print(f"{w:10.1f} {w / RATIO:10.2f} {int(sp.ink[('128', 'loose')].sum()):7d} "
              f"{int(sp.ink[('128', 'strict')].sum()):7d}")


if __name__ == "__main__":
    main()
    thin_strokes()
