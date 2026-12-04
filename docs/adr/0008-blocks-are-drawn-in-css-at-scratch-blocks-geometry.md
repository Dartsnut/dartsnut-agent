# 0008 — Blocks are drawn in CSS, at scratch-blocks' own geometry

The editor uses the same React block component in the palette and on the canvas. Each row has a CSS silhouette sampled from Scratch Blocks 1.1.6 geometry at Scratch GUI's 0.675 zoom. Tabs are separate clipped elements that share the notch profile. Editable fields and noop marks are DOM elements. Four glyphs come from the corresponding Apache-licensed Scratch Blocks assets. The flyout and new manifest blocks share the classic literal shadows and dropdown defaults.

*Considered options:* a canvas (rejected — text stops being selectable and the mark and the inputs stop being elements, so every hit test and every caret becomes hand-built); a port of scratch-blocks' SVG renderer (rejected — it drags Blockly's machinery in and leaves a second drawing codebase to keep in step); keeping the iframe (rejected in 0001).

*Consequences:* the curves are sampled into polygons and covered by `blockShape.test.ts`. Scratch Blocks remains a visual reference. A C-block's bars and spine render separately, and its outer connection is still below the foot.

The block silhouette and C-block spine share a thin inset stroke tinted with the block's fill. Rear stroke layers overlap at connected edges to cover subpixel gaps without moving the blocks or their connection points. Fields use their category's edge color, and insertion markers omit the stroke.

A canvas drag carries the grabbed block and its connected suffix at the original pointer offset. Snap candidates exclude that suffix and its nested blocks; geometry is measured without the insertion gap. Cancellation never writes to the manifest.

Empty Boolean sockets share the pointed outline of Boolean blocks and accept drops, not typed literals. The active Boolean drop highlight follows that silhouette.

Lifting an authored reporter reveals its source socket or shadow in the preview. Its new bounds are measured before snapping. Returning to the source or cancelling keeps the original attachment.

The editor groups its continuous palette behind a category rail. Sprite and Stage selection live below the emulator in wide windows and in the editor toolbar when the emulator pane is hidden. Both controls edit the same loaded document.

The sprite panel uses the remaining height after the emulator viewport and controls. The palette uses the classic core-block order, with the device's additional supported blocks following their category. Static menus are nested as SB3 shadows in both the preview and the saved block.

The Scratch header is a Tauri drag region. Undo, Redo, and Retry save opt out so their clicks reach the controls. Scratch saves edits to the archive after they settle. The green flag flushes pending edits and reloads the emulator when the archive has changed.

The Variables palette exposes stage-wide and sprite-local variables and lists, including their saved initial values. Data fields keep native SB3 IDs. Renames update references while preserving their representation. Deletion keeps referenced blocks in the scripts and marks their missing data fields. The stage area draws no monitors.

Its flyout follows Scratch's order: make a variable, one reporter per variable sorted by name, the set and change blocks bound to the first, make a list, one reporter per list, then the list blocks. Renaming and deleting a definition live in a collapsed panel after the flyout rather than in Scratch's per-block context menu.
