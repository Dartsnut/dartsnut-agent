# Scratch parity harness

Run from the repository root with `pydartsnut-scratch` and its dependencies installed in Python, plus Chrome or Chromium with WebGL support.

```sh
python docs/scratch/parity.py --chrome /path/to/chrome --out /tmp/scratch-parity
```

The runner downloads SHA-256-verified Scratch VM 4.2.0, renderer 1.0.13, and storage 2.3.5 browser bundles. It starts Chrome with a temporary profile and serves the two committed projects on loopback. Each project runs twice per runtime with the same seed and input sequence. The runner checks that both state traces and frames repeat byte for byte. `--ticks` defaults to 240 and `--seed` defaults to 1.

Each tick reports changes to target state and sound starts, plus the number of differing RGB pixels. With `--out`, each project gets a ZIP containing both JSON traces and both frame sequences. Each `.rgb` frame is 128×96×3 bytes in row-major RGB order. Scratch renders at 480×360 and the comparison samples that frame at 128×96 by nearest neighbor. The engine draws directly at 128×96. Target traces normalize floating-point values to six decimal places and omit display text that can contain timer readings. The runner refuses fixtures with wall-clock reporters. The scheduler and glides use the replay's 30 Hz tick clock.

Animate this audio starts on green flag. Flappy Bird gets a Start click at tick 4 and taps every ten ticks from tick 20. The Scratch sound adapter completes voices using the archive's sample counts and rates. The engine uses its headless duration path. Sound-start events measure script timing. Native decoding, mixer effects, and audible output have separate acceptance under #54.

With the packaged engine 0.4.0 on macOS and Chrome 158, Animate this audio had matching state on all 240 ticks. Its first three sounds started on ticks 1, 152, and 163 in both runtimes. Flappy Bird showed state differences on all 240 ticks, including sprite state and different sound-start times after Start. Both projects showed pixel differences on all 240 ticks. The command exits successfully when replay and reproducibility checks pass and prints the differences for investigation.
