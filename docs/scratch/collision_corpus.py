"""Price ADR-0004's collision lattice on real projects: 128x96 against 480x360.

Every `touching (sprite)` the project asks is answered twice at the same state —
once on the shipped 128x96 lattice, once on the 1-unit stage lattice scratch-vm
samples — and the two answers are counted. Same engine, same rule (`alpha > 0`),
same costumes, different texel pitch: what differs is the lattice and nothing
else.

    uv run --with pydartsnut-scratch==0.4.1 python collision_corpus.py --sb3 "…/Flappy Bird!.sb3" --flap-below -10

This historical measurement requires the pre-native lattice of engine 0.4.1.

`--tap-every N` presses the panel's A button every N ticks, and `--flap-below Y`
presses it whenever the named sprite is below Y. Both are the panel's one input:
a press is one poll of `mouse down?`.
"""

from __future__ import annotations

import argparse
import collections
import random
import sys

import numpy as np

from pydartsnut_scratch import blocks as impl
from pydartsnut_scratch.inputs import InputState
from pydartsnut_scratch.project import load
from pydartsnut_scratch.renderer import UNIT
from pydartsnut_scratch.runtime import Engine

REFERENCE_UNIT = 1.0  # 480x360: one texel per stage unit, as scratch-vm samples
ORIGINAL = impl.touching


def run(
    path: str,
    ticks: int,
    tap_every: int,
    flap_below: float | None,
    sprite: str | None,
    start_sprite: str | None,
) -> dict:
    project = load(path)
    inputs = InputState()
    engine = Engine(project, inputs)

    rows: list[tuple[int, str, str, bool, bool]] = []
    queries = [0]
    clock = [0]

    def probe(engine, target, block):
        queries[0] += 1
        engine.renderer.collision_unit = UNIT
        at_panel = ORIGINAL(engine, target, block)
        engine.renderer.collision_unit = REFERENCE_UNIT
        at_stage = ORIGINAL(engine, target, block)
        engine.renderer.collision_unit = UNIT
        if at_panel != at_stage:
            wanted = impl.values.to_string(
                engine.input_value(target, block, "TOUCHINGOBJECTMENU", "")
            ).strip()
            rows.append((clock[0], target.name, wanted, at_panel, at_stage))
        return at_panel

    impl.touching = probe
    impl.REPORTERS["sensing_touchingobject"] = probe
    try:
        pilot = next(
            (s for s in project.sprites if sprite and s.name == sprite),
            None,
        ) or next((s for s in project.sprites if s.name.lower() == "bird"), None)
        engine.green_flag()
        died_at = None
        was_dying = {
            (target.name, variable): str(entry[1]).lower() == "true"
            for target in project.targets()
            for variable, entry in target.variables.items()
            if str(entry[0]).endswith(".die")
        }
        start = next((s for s in project.sprites if s.name == start_sprite), None)
        for tick in range(ticks):
            clock[0] = tick
            press = bool(tap_every and tick % tap_every == 0)
            if flap_below is not None and pilot is not None and pilot.y < flap_below:
                press = True
            pointer = (0.0, 0.0)
            if start is not None and tick == 3:
                press = True
                pointer = (start.x, start.y)
            inputs.pointer = pointer
            inputs.mouse_down = press
            engine.tick()
            inputs.mouse_down = False
            for (name, variable), dying in list(was_dying.items()):
                target = next(t for t in project.targets() if t.name == name)
                now = str(target.variables[variable][1]).lower() == "true"
                if now and not dying and died_at is None:
                    died_at = tick
                was_dying[(name, variable)] = now
            if died_at is not None:
                break
    finally:
        impl.touching = ORIGINAL
        impl.REPORTERS["sensing_touchingobject"] = ORIGINAL

    return {
        "path": path,
        "ticks": tick + 1,
        "queries": queries[0],
        "rows": rows,
        "died_at": died_at,
    }


def sweep(engine, path: str, ticks: int, start_sprite: str | None, axis: str) -> None:
    """Walk a live sprite across a live neighbour and find where each lattice flips.

    The per-query count says how often a run noticed; this says how wide the band
    is, in stage units, for the costumes the project actually ships.
    """
    project = engine.project
    pilot = next((s for s in project.sprites if s.name == "Bird"), None)
    start = next((s for s in project.sprites if s.name == start_sprite), None)
    engine.green_flag()
    was_dying = {
        (target.name, variable): str(entry[1]).lower() == "true"
        for target in project.targets()
        for variable, entry in target.variables.items()
        if str(entry[0]).endswith(".die")
    }
    for tick in range(ticks):
        opening = start is not None and tick == 3
        engine.inputs.pointer = (start.x, start.y) if opening else (0.0, 0.0)
        # A tap whenever the bird drops opens the menu and keeps the run alive:
        # the panel's only input is one press, and a project that gates on it
        # needs a rhythm rather than a click.
        engine.inputs.mouse_down = opening or (tick % 3 == 0 and pilot is not None and pilot.y < 0)
        engine.tick()
        engine.inputs.mouse_down = False
        if tick > 20 and any(
            s.name == "Pipe" and s.visible and abs(s.x - pilot.x) < 6 for s in project.sprites
        ):
            break
        died = False
        for (name, variable), dying in list(was_dying.items()):
            target = next(t for t in project.targets() if t.name == name)
            now = str(target.variables[variable][1]).lower() == "true"
            died = died or (now and not dying)
            was_dying[(name, variable)] = now
        if died:
            print(f"  the run died at tick {tick} (y={pilot.y:.1f}) before a pipe was in reach")
            break
    neighbours = [
        s for s in project.sprites
        if s.name in ("Pipe", "Ground", "Ground2") and s.visible
        and abs(s.x - pilot.x) < 30
    ]
    print(f"\n{path}")
    print(f"  swept at tick {ticks}: pilot {pilot.name} at ({pilot.x:.1f}, {pilot.y:.1f})")
    for other in neighbours:
        original = pilot.y
        span = (80, -80, 0.25) if axis == "y" else (-90, 90, 0.25)
        start_at, end_at, step = span
        first = {"panel": None, "stage": None}
        value = start_at
        while (step > 0 and value <= end_at) or (step < 0 and value >= end_at):
            if axis == "y":
                pilot.y = value
            else:
                pilot.x = value
            for name, unit in (("panel", UNIT), ("stage", REFERENCE_UNIT)):
                engine.renderer.collision_unit = unit
                if first[name] is None and ORIGINAL(
                    engine, pilot, {"inputs": {"TOUCHINGOBJECTMENU": [1, [11, other.name, None]]}}
                ):
                    first[name] = value
            value += step
        pilot.y, pilot.x = original, pilot.x
        engine.renderer.collision_unit = UNIT
        panel, stage = first["panel"], first["stage"]
        band = None if panel is None or stage is None else abs(panel - stage)
        print(
            f"    {pilot.name} -> {other.name:8s} at x={other.x:7.1f}:"
            f" 128 first at {panel}  |  480 first at {stage}"
            + (f"  |  band {band:.2f} stage units" if band is not None else "")
        )


def coverage_overlap(engine, a, b, unit: float) -> bool:
    """What `alpha > 0` per covered texel would say (ADR-0004's rule), which the
    draw call cannot produce: a texel is ink if any part of the sprite reached
    it, approximated here by growing each mask one texel."""
    first, second = engine.renderer.ink_mask(a, unit), engine.renderer.ink_mask(b, unit)
    if first is None or second is None:
        return False
    grown = first.copy()
    for row, column in ((0, 1), (0, -1), (1, 0), (-1, 0), (1, 1), (1, -1), (-1, 1), (-1, -1)):
        grown |= np.roll(np.roll(first, row, 0), column, 1)
    return bool((grown & second).any())


def first_contact(engine, pilot, other, axis: str, start: float, end: float) -> dict:
    """Where each lattice first reports contact, walking `pilot` along `axis`."""
    original = (pilot.x, pilot.y)
    found: dict[str, float | None] = {"panel": None, "coverage": None, "stage": None}
    block = {"inputs": {"TOUCHINGOBJECTMENU": [1, [11, other.name, None]]}}

    def at(value: float) -> None:
        if axis == "y":
            pilot.y = value
        else:
            pilot.x = value
        if found["coverage"] is None and coverage_overlap(engine, pilot, other, UNIT):
            found["coverage"] = value
        for name, unit in (("panel", UNIT), ("stage", REFERENCE_UNIT)):
            engine.renderer.collision_unit = unit
            if found[name] is None and ORIGINAL(engine, pilot, block):
                found[name] = value

    steps = abs(end - start) / 2.0
    value = start
    while steps and (value - end) * (1 if start < end else -1) <= 0:
        at(value)
        value += 2.0 if start < end else -2.0
        steps -= 1
    # Refine each answer to a twentieth of a unit around the coarse edge.
    for name in found:
        if found[name] is None:
            continue
        edge = found[name]
        found[name] = None
        probe = edge - 2.0 if start < end else edge + 2.0
        for _ in range(80):
            at(probe)
            probe += 0.05 if start < end else -0.05
    pilot.x, pilot.y = original
    engine.renderer.collision_unit = UNIT
    return found


def band(project, path: str, pairs: list[str], axis: str) -> None:
    """How far apart the two lattices put first contact, on the project's own sprites."""
    engine = Engine(project, InputState())
    print(f"\n{path}")
    for pair in pairs:
        pilot_name, other_name = pair.split(":")
        pilot = next((s for s in project.sprites if s.name == pilot_name), None)
        other = next((s for s in project.sprites if s.name == other_name), None)
        if pilot is None or other is None:
            print(f"  {pair}: no such sprite")
            continue
        for sprite in (pilot, other):
            sprite.visible = True
        other.x, other.y = 0.0, 0.0
        pilot.x, pilot.y = 0.0, 0.0
        found = first_contact(engine, pilot, other, axis, 400.0, -400.0)
        panel, coverage, stage = found["panel"], found["coverage"], found["stage"]
        gap = None if panel is None or stage is None else panel - stage
        sign = "128 fires early" if gap and gap > 0 else "128 misses"
        print(
            f"  {pilot_name} -> {other_name}: texel-centre 128 first at {axis}={panel}"
            f" | coverage 128 at {axis}={coverage}"
            f" | 480 first at {axis}={stage}"
            + (f" | centre band {abs(gap):.2f} units, {sign}" if gap is not None else "")
        )


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sb3", action="append", required=True)
    parser.add_argument("--ticks", type=int, default=600)
    parser.add_argument("--tap-every", type=int, default=0)
    parser.add_argument("--flap-below", type=float, default=None)
    parser.add_argument("--sprite", default=None, help="the sprite --flap-below steers")
    parser.add_argument("--seed", type=int, default=0, help="fixes pick random, so a run repeats")
    parser.add_argument(
        "--sweep",
        type=int,
        default=0,
        help="stand at this tick and walk the pilot across each neighbour instead",
    )
    parser.add_argument("--axis", choices=("y", "x"), default="y")
    parser.add_argument(
        "--band",
        action="append",
        default=[],
        metavar="PILOT:OTHER",
        help="stand the two sprites face to face and walk the pilot through",
    )
    parser.add_argument(
        "--start-sprite",
        default=None,
        help="press on this sprite once, at tick 3, the way a player opens a menu",
    )
    args = parser.parse_args(argv)
    random.seed(args.seed)

    for path in args.sb3:
        if args.band:
            band(load(path), path, args.band, args.axis)
            continue
        if args.sweep:
            project = load(path)
            engine = Engine(project, InputState())
            sweep(engine, path, args.sweep, args.start_sprite, args.axis)
            continue
        result = run(
            path, args.ticks, args.tap_every, args.flap_below, args.sprite, args.start_sprite
        )
        rows = result["rows"]
        false_positive = sum(1 for row in rows if row[3] and not row[4])
        false_negative = sum(1 for row in rows if row[4] and not row[3])
        pairs = collections.Counter(f"{a} touches {b!r}" for _, a, b, _, _ in rows)
        share = 100.0 * len(rows) / max(result["queries"], 1)
        print(f"\n{path}")
        print(
            f"  ticks {result['ticks']}, queries {result['queries']},"
            f" died_at {result['died_at']}"
        )
        print(
            f"  disagreements {len(rows)} ({share:.2f}% of queries)"
            f" — false+ {false_positive}, false- {false_negative}"
        )
        for pair, count in pairs.most_common():
            print(f"    {count:5d}  {pair}")
        for tick, pilot, wanted, panel, stage in rows[:6]:
            print(f"    at tick {tick}: {pilot} vs {wanted!r} 128={panel} 480={stage}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
