# 0011 — Update artwork without restarting the project

A completed paint gesture updates the local emulator without reloading the project. Restarting on every edit would lose the very animation frame, position and variable values the author is trying to inspect. A live artwork update is distinct from both a green flag and a workspace reload in [0005](0005-green-flag-and-stop-reach-the-engine-through-a-control-file.md).

## Authored state and playback

- Editing costume B while a script displays A does not switch the running sprite to B. Every instance wearing B, including clones, sees the revision; other instances see it when they next wear B. Existing pen stamps remain as drawn. Editing a backdrop does not fire a backdrop-switch event.
- A sprite inspector edit changes only the chosen property in the running preview. Scripts may change it again. Playback alone never writes runtime positions or variable values into the archive.
- While stopped, redraw edits without advancing scripts, accepting gameplay input or retaining the pixels of removed clones. Green flag starts a clean run from the latest authored state, including clearing pen ink. A target change restarts the local preview; artwork changes do not.

## One editing history

Scripts, artwork and asset operations share one chronological undo/redo history. Switching tabs, sprites, costumes or backdrops must not clear it. Undoing a paint gesture updates the preview just like painting it. This deliberately differs from Scratch Paint’s per-image history.

Autosave replaces explicit artwork saves. Commit the manifest and changed assets together, preserve untouched assets and script order, and keep the artwork needed by undo/redo available. Never replace newer pending edits with an older disk snapshot. A failed save keeps the draft for retry and the previous archive intact. Running, deploying or leaving the workspace must not silently proceed with unsaved edits.
