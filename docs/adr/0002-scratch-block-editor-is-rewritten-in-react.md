# 0002 — The Scratch block editor is rewritten in React 18 inside the Tauri renderer

Once 0001 removed the vendored `scratch-gui` iframe, the app has no block editor. Rather than restore the iframe, the editor is rewritten as part of this renderer's React 18 tree, so the app owns its whole Scratch surface and shares one build.

*Considered options:* keep `scratch-gui` as an authoring-only iframe (rejected — reintroduces the node dependency and the webview failures 0001 exists to end); author outside the app and ship a player (rejected — the product is the workspace-opening editor).

*Consequences:* the editor is the larger of the two halves by far, so it lands in reducible slices rather than one piece; the event vocabulary is what the device has (a dart hit is the pointer, 0007; arrows, A and B), the palette offers only that, and a block a ported project carries that the engine does not implement is drawn in place with a noop mark rather than removed (0006). The guarded read and save in `scratch_project.rs` survive as `read_scratch_json` and `save_scratch_json`, which the new editor writes through; the iframe, its base64 framing, the bridge protocol and the byte-shaped `read_scratch_project` / `save_scratch_project` they served are gone (#36). The medium the blocks are drawn in is 0008.
