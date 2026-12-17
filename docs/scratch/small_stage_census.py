"""What a project loses when it is drawn on the 128x96 panel.

The stage is authored for 128x96 (ADR-0004), so a project that only reads at
480x360 is a project that needs editing, not a renderer that needs upscaling.
This says which costumes vanish and which are too thin to read, per project.

    uv run --with pydartsnut-scratch==0.4.1 python small_stage_census.py PROJECT.sb3 [...]

This historical measurement requires the pre-native lattice of engine 0.4.1.
"""

from __future__ import annotations

import sys

import numpy as np

from pydartsnut_scratch.project import load
from pydartsnut_scratch.renderer import UNIT, Renderer

REFERENCE_UNIT = 1.0  # 480x360, one texel per stage unit
IDEAL = (1 / 3.75) ** 2  # texels kept when the same shape is drawn on the panel


def census(path: str) -> int:
    project = load(path)
    renderer = Renderer(project)
    print(f"\n== {path.rsplit('/', 1)[-1]}")
    print(
        f"   {'sprite':<14} {'costume':<16} {'size':>5} {'480 ink':>8} {'128 ink':>8}"
        f" {'extent':>12}  verdict"
    )
    problems = 0
    for sprite in project.sprites:
        if not sprite.costumes:
            continue
        costume = sprite.costume
        if costume is None or costume.empty:
            continue  # a blank costume is a deliberate "draw nothing"
        was = sprite.visible
        sprite.visible = True
        try:
            big = renderer.ink_mask(sprite, REFERENCE_UNIT)
            small = renderer.ink_mask(sprite, UNIT)
        finally:
            sprite.visible = was
        n_big = 0 if big is None else int(big.sum())
        n_small = 0 if small is None else int(small.sum())
        # A shape sampled onto a lattice one 3.75th as fine keeps (1/3.75)**2
        # of its texels. Much less than that means the ink is thinner than a
        # texel somewhere and the drop-sampling erased it.
        kept = n_small / n_big if n_big else 0.0
        if n_big == 0:
            # Nothing at 480 either: a deliberately blank costume ("hidden"),
            # not something the panel lost.
            verdict = "blank by design"
        elif n_small == 0:
            verdict = "VANISHES at 128"
            problems += 1
        elif kept < 0.5 * IDEAL:
            verdict = f"thin: keeps {kept:.0%} of {IDEAL:.0%}"
            problems += 1
        else:
            verdict = "ok"
        if big is not None and n_small:
            ys, xs = np.nonzero(small)
            extent = f"{xs.max() - xs.min() + 1}x{ys.max() - ys.min() + 1} texels"
        else:
            extent = "-"
        print(
            f"   {sprite.name:<14} {costume.name[:16]:<16} {sprite.size:>5.0f}"
            f" {n_big:>8} {n_small:>8} {extent:>12}  {verdict}"
        )
    print(f"   {problems} costume(s) need attention")
    return problems


def main(argv: list[str]) -> int:
    total = sum(census(path) for path in argv[1:])
    return 0 if total == 0 else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
