# Scratch acceptance corpus

These are the two external Scratch projects used for current acceptance checks:

| Fixture | SHA-256 | Coverage |
|---|---|---|
| `Animate this audio.sb3` | `2fcf706ec43c029ec7782bf5c5dbad1139a186baca631249267ac63a675852dd` | Sound playback, `play until done`, costumes, events and timing |
| `Flappy Bird!.sb3` | `6f54093f96d70bcbf8946e07f1345ab5673345661752288e58e73fc23a3ab416` | Multi-target scripts, broadcasts, variables, timing, input, collisions, costumes and sound |

The projects were authored outside this editor. Keep this directory outside any workspace root so `.sb3` files cannot be mistaken for user projects during scanner tests.
