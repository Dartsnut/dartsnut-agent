# 0010 — Own the vector and bitmap paint editor

Implement the interactions and tools of [Scratch Paint 16.1.0](https://github.com/scratchfoundation/scratch-editor/tree/1440d083a314794820e1e0f0201b25b8ec4f3af5/packages/scratch-paint) in the app’s React editor, using its own visual language. Use the upstream package as a behavioural reference, not a source of code or a bundle to embed. This keeps the editor ownership decision in [0002](0002-scratch-block-editor-is-rewritten-in-react.md) and avoids coupling the app to the AGPL package and its fixed artboard.

## Authoring at device scale

Costumes and backdrops share the paint editor. The artboard shows the [native stage area](0009-native-scratch-stage-and-run-targets.md), with guides for the main panel, bottom panel and hidden region where applicable. Users can pan and zoom to work outside it. A guide limits what the device displays, not what an asset can contain.

New artwork starts in vector mode. New bitmaps use one source pixel per stage unit. Existing artwork retains its dimensions, density and rotation centre. A sprite inspector exposes x, y, size, direction, rotation style and visibility, including positions outside the stage. The editor and shared engine use a common redistributable font set with Chinese, Japanese and Korean coverage rather than relying on different host fonts.

## Editing contract

- Match the reference’s vector and bitmap drawing tools, path and Bézier node editing, shapes, text, fills, gradients, outlines, transparency, eyedropper, selection, transforms, grouping, stacking, clipboard, shortcuts, zoom, undo/redo and format conversion.
- Keep vector edits as SVG and bitmap edits as bitmap. Convert only on request. Preserve unfamiliar SVG elements and their data; if a change would destroy them, require explicit conversion or editing a duplicate. Never silently flatten the original or append a PNG on every SVG edit.
- Provide local thumbnails, active appearance selection, create, upload, duplicate, rename, delete, reorder, SVG/PNG export, copying costumes between sprites and `.sprite3` import. The online asset library, surprise picker and backpack are outside the paint editor.
- Keep names unique and update named block references on rename. Keep duplicates independently editable, preserve the identity of the active appearance when reordering and prevent deletion of the last costume or backdrop.

Artwork shares the project's autosave and undo history and supports [live preview updates](0011-live-artwork-and-project-history.md). A bitmap-only editor would lose editable paths and text, precisely the information authors need to tune imported art for a smaller stage.
