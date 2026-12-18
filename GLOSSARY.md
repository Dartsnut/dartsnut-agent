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
The part of the app where authors edit scripts and artwork in a **Scratch workspace**.
_Avoid_: scratch-ui, scratch-gui, iframe editor, blockly

**Paint editor**:
The part of the **Scratch editor** for drawing and editing **costumes** and **backdrops** in vector or bitmap mode.
_Avoid_: costume-only editor, bitmap editor

**Run target**:
The role and native dimensions selected for preview and deployment. Changing a **Scratch workspace**'s run target leaves its scripts and artwork unchanged.
_Avoid_: project kind, screen size, sprite target

**Scratch game**:
An interactive Scratch project with a 128×160 **stage area**, the default **run target** for a standalone `.sb3`. The entire main **panel** accepts dart hits.
_Avoid_: full-screen widget

**Scratch widget**:
A silent, display-only Scratch project that starts automatically in its assigned slot. Its standalone **run targets** are 128×128, 128×64 and 64×32.
_Avoid_: scaled game

**Block vocabulary**:
The single table of Scratch opcodes — shape, label, argument spec, whether the engine implements it, and which input it needs — that the engine's dispatch, the editor's palette and its **noop marks** are all generated from.
_Avoid_: block definitions, palette config, opcode list

**Stage**:
The scene in a Scratch project where sprites move over a **backdrop**. Its origin is at the centre, with x increasing to the right and y increasing upwards.
_Avoid_: screen, canvas, viewport

**Stage unit**:
A distance of one native **stage area** pixel along either axis, independent of **emulator** zoom.
_Avoid_: pixel, stage pixel, point

**Stage area**:
The rectangular grid of native pixels on which the **stage** is drawn. A 128×160 **stage area** includes the lower-right 64×32 region that the **panel** cannot show.
_Avoid_: render area, viewport, framebuffer, canvas size

**Sprite**:
An actor on the **stage** with its own scripts, position, size, direction, rotation style, visibility and **costumes**.
_Avoid_: costume, image

**Costume**:
One of a **sprite**'s selectable appearances, with its own artwork and **rotation centre**.
_Avoid_: sprite, skin

**Rotation centre**:
The point in a **costume** that sits at the **sprite**'s position on the **stage** and around which the artwork turns. It need not be the middle of the artwork.
_Avoid_: image centre

**Backdrop**:
One of the **stage**'s selectable background images.
_Avoid_: wallpaper, background sprite

**Live artwork update**:
A change to a **costume** or **backdrop** that appears in the **emulator** without restarting scripts or resetting **sprite** positions or variables.
_Avoid_: reload, restart

**Bitmap resolution**:
The number of source bitmap pixels per **stage unit** along each axis at 100% size. A 64×64 **costume** at resolution 2 spans 32×32 **stage units**.
_Avoid_: stage resolution, zoom

**Panel**:
The device's 128×128 main panel and 64×32 bottom panel. In a 128×160 frame, the main panel shows the top 128 rows and the bottom panel shows the left half of the last 32 rows.
_Avoid_: screen, display, surface

**Emulator**:
The app's local stand-in for the device. Python and Scratch share the same main **panel** pixel scale, so a 128×64 widget occupies half its height.
_Avoid_: shim, simulator

**pydartsnut ABI**:
The contract between the emulator and the Python process it runs — a shared-memory framebuffer (PDI) the process paints, an input ring (PDO) of six buttons and dart impacts, and the **control file** in the process's data-store directory carrying `greenflag` and `stop`.
_Avoid_: shim protocol, bridge

**Control file**:
The one file the app writes to drive a running engine: a sequence number and the current command, polled each tick so a repeated poll never repeats a command.
_Avoid_: command channel, signal, ipc socket
