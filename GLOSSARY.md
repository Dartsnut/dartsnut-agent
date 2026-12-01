# Dartsnut Agent

The Tauri desktop app that opens, runs, and deploys Dartsnut projects — Python games and widgets, and Scratch 3 payloads — to a 128×160 device and its local stand-in.

## Language

**Workspace**:
The folder a project lives in: the unit the app opens, names in the sidebar, and guards every path against.
_Avoid_: project folder, directory

**Project kind**:
Which of the two payload shapes a workspace carries — `python` (`main.py` + `pyproject.toml`, optionally a widget `conf.json`) or `scratch` (exactly one `.sb3` at the root).
_Avoid_: project type (that is the eligibility taxonomy: game, widget, scratch)

**Scratch workspace**:
A workspace holding exactly one `.sb3` at its root and nothing of Python — no `main.py`, no `pyproject.toml`, no `conf.json`. The device, not the app, writes launch scaffolding at install.
_Avoid_: sb3 folder, scratch project

**Unsupported block**:
A block in the **block vocabulary** the engine does not implement. It stays in the project, is drawn in the editor with a **noop mark**, and does nothing at run time.
_Avoid_: dead block, stripped block, removed block, disabled block

**Noop mark**:
The warning tint and one-line reason drawn on an **unsupported block**. It states what the device will do, not that the editor cannot display the block.
_Avoid_: highlight, error, greyed out

**Scratch engine**:
The Python implementation that loads a Scratch workspace's `.sb3`, executes it, and paints its stage area. One engine, pinned to one version, shared by the desktop app and the device firmware.
_Avoid_: python runtime (already the managed Python/uv toolchain), scratch-ui, scratch-vm, player

**Scratch editor**:
The app's own block editor for a Scratch workspace: what the vendored `scratch-gui` iframe used to be. It edits scripts, and reads and writes the workspace's `.sb3`.
_Avoid_: scratch-ui, scratch-gui, iframe editor, blockly

**Block vocabulary**:
The single table of Scratch opcodes — shape, label, argument spec, whether the engine implements it, and which input it needs — that the engine's dispatch, the editor's palette and its **noop marks** are all generated from.
_Avoid_: block definitions, palette config, opcode list

**Stage**:
A Scratch project's 480×360 canvas, origin at its centre, x spanning ±240 and y spanning ±180.
_Avoid_: screen, canvas, viewport

**Stage unit**:
One of the stage's 480×360 coordinate units — the space Scratch scripts, sprite positions and hitboxes are written in. The engine samples at 128×96, where one texel spans 3.75 stage units, so a distance quoted in stage units is 3.75 times the same distance in texels.
_Avoid_: pixel, stage pixel, point

**Stage area**:
The 128×96 region at the top of the panel that the stage is painted into, a uniform 3.75:1 reduction preserving the 4:3 aspect. It is the engine's render target, so collision and pixel sampling happen at this size, and it is what a project is authored for — not a preview of a 480×360 canvas. Art thinner than the 3.75 **stage units** one texel spans does not exist on it.
_Avoid_: render area, viewport, framebuffer, canvas size

**Panel**:
The device's 128×160 display: a 128×128 main panel above a 64×32 bottom panel.
_Avoid_: screen, display, surface

**Emulator**:
The app's local stand-in for the device: Rust supervises one Python process and polls the framebuffer it publishes.
_Avoid_: shim, simulator

**pydartsnut ABI**:
The contract between the emulator and the Python process it runs — a shared-memory framebuffer (PDI) the process paints, an input ring (PDO) of six buttons and dart impacts, and the **control file** in the process's data-store directory carrying `greenflag` and `stop`.
_Avoid_: shim protocol, bridge

**Control file**:
The one file the app writes to drive a running engine: a sequence number and the current command, polled each tick so a repeated poll never repeats a command.
_Avoid_: command channel, signal, ipc socket
