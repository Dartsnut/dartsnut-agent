# 0002 — The Scratch block editor is rewritten in React 18 inside the Tauri renderer

Once 0001 removed the vendored `scratch-gui` iframe, the app has no block editor. Rather than restore the iframe, the editor is rewritten as part of this renderer's React 18 tree, so the app owns its whole Scratch surface and shares one build.

*Considered options:* keep `scratch-gui` as an authoring-only iframe (rejected — reintroduces the node dependency and the webview failures 0001 exists to end); author outside the app and ship a player (rejected — the product is the workspace-opening editor).

*Consequences:* the editor is the larger of the two halves by far, so it lands in reducible slices rather than one piece; the event vocabulary is cut to what the device has (mouse click, arrows, A, B, dart impacts) and dropped events are named in the UI for third-party projects rather than shown as working blocks. The guarded read and save commands in `scratch_project.rs` survive because the new editor writes through them; the iframe, its base64 framing and the bridge protocol do not, and #36 is where that lands.
