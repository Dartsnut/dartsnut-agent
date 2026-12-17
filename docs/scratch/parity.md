# Scratch parity harness

Run from the repository root with `pydartsnut-scratch` and its dependencies installed in Python, plus Chrome or Chromium with WebGL support.

```sh
python docs/scratch/parity.py --chrome /path/to/chrome --out /tmp/scratch-parity
```

The runner downloads SHA-256-verified Scratch VM 4.2.0, renderer 1.0.13, and storage 2.3.5 browser bundles. It starts Chrome with a temporary profile and serves the two committed projects on loopback. Each project runs twice per runtime with the same seed and input sequence. Both state traces and the Dartsnut frames must repeat byte for byte. `--ticks` defaults to 240 and `--seed` defaults to 1.

Each tick reports changes to target state and sound starts. With `--out`, each project gets a ZIP containing both JSON traces and native 128×160×3 row-major RGB frames from Dartsnut. Browser state is a diagnostic, not a native pixel oracle: the shared engine's `tests/test_engine.py` checks expected RGB on hand-authored native art, and its game and widget launch tests check the actual shared-memory frames. Target traces normalize floating-point values to six decimal places and omit display text that can contain timer readings. The runner refuses fixtures with wall-clock reporters. The scheduler and glides use the replay's 30 Hz tick clock.

Animate this audio starts on green flag. Flappy Bird gets a Start click at tick 4 and taps every ten ticks from tick 20. The Scratch sound adapter completes voices using the archive's sample counts and rates. The engine uses its headless duration path. Sound-start events measure script timing. Native decoding, mixer effects, and audible output have separate acceptance under #54.

The command exits successfully when reproducibility checks pass, and prints state differences for investigation. The original 480×360 projects are unchanged and may have authored coordinates outside the native Dartsnut stage.
