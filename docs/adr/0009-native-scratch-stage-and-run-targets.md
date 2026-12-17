# 0009 — Render Scratch at the run target’s native size

Supersedes the stage geometry and control band in [0001](0001-scratch-runs-on-a-shared-python-engine.md), the fixed raster in [0004](0004-the-scratch-engine-renders-at-128x96.md) and the coordinate conversion in [0007](0007-a-dart-hit-is-the-pointer.md). The shared engine renders directly into the selected pixel grid. Authors adapt projects to the device; neither the editor nor the engine fits a 480×360 scene to the panel.

## Run targets

The toolbar offers the combinations the firmware can sideload. A bare `.sb3` defaults to a game. The choice lives beside the archive in `.dartsnut/scratch.json`, not in the Scratch project. Switching targets flushes pending edits and restarts the local preview without changing scripts or artwork. It never pushes to a device automatically.

| Role | Stage area | Standalone preview and sideload |
| --- | --- | --- |
| Game | 128×160 | Main panel plus the left 64×32 of the bottom 32 rows |
| Widget | 128×128 | Main panel |
| Widget | 128×64 | Upper half of the main panel |
| Widget | 64×32 | Bottom panel only |

Firmware sideload selects game mode at 128×160 and widget mode at the other three sizes. Do not introduce a new role field or offer a 128×160 widget that would launch as a game. Installed widget pages are different: backend metadata identifies a widget and the page rectangle supplies its size and position. Keep that path intact. Use the selected role and size for Community submission under the existing registration and control rules.

Python and Scratch share the same emulator placement, including hardware screenshots and display metadata. A 128×64 frame occupies half the main panel at the same pixel scale as a game, with unused space black. Raw captures keep their native dimensions.

## Coordinates and input

One stage unit is one native pixel along either axis. The origin is at the centre, x right and y up. Motion, edges, bounce, collision, colour sensing and pen use that grid. The game stage is one rectangle, even where the lower-right 64×32 is not visible. The physical board covers the top 128×128 only: the dart at panel `(64, 64)` lands at stage `(0, 16)`.

Device games start automatically. All 128 dart rows and all six gameplay buttons belong to the game; no flag or stop band is reserved. Desktop flag and stop stay outside the stage. Widgets start automatically, are silent and receive no input or parameters. Hide unavailable input and sound blocks from the widget palette, explain restrictions on imported blocks and preserve the timing of silent `play sound until done`.

## Third-party projects

Opening, running or installing a project leaves the `.sb3` byte-for-byte intact. Honour authored positions, size, rotation centres and bitmap resolution. Clip out-of-bounds art at draw time; do not resize a backdrop to cover the stage or move an off-stage sprite into view. Derive missing SVG bounds in memory when possible. Keep unsupported built-in blocks and mark them as in [0006](0006-unsupported-scratch-content-is-kept-and-marked.md); invalid payloads and unsafe external extension loading remain disallowed.

The former 3.75:1 reduction and widget letterboxing preserved a complete Scratch scene but changed the size of every object and the sampling grid. Native drawing deliberately gives up that automatic fit. A sprite at x = 200 stays there even when no part of it is visible.
