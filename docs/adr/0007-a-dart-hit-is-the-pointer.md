# 0007 — A dart hit is the pointer

The pointer decision stands. [0009](0009-native-scratch-stage-and-run-targets.md) defines the conversion from panel pixels to native stage coordinates.

The device has no mouse, so nothing in the app tracks one. The only pointer event is a dart landing: at the tick it lands it sets the pointer's stage position and `mouse down?` for that one poll, and every block that reads the pointer resolves against where the dart struck — `mouse x`, `mouse y`, `touching (mouse-pointer)?`, `distance to (mouse-pointer)`, `go to (mouse-pointer)`, `point towards (mouse-pointer)`, `glide to (mouse-pointer)`. `when this sprite clicked` fires from a hit whose point is inside the sprite, and the `dart` broadcast fires from the same hit. Drag mode is stored and has no gesture; it is the one mouse block that noops.

*Considered options:* a live pointer fed by the app's own cursor (rejected — a preview that tracks a mouse shows projects working that can never work on hardware); noop every pointer reader (rejected — a coordinate hit test is precisely what a board project needs, and beerpong gates its throw on `mouse x`); a bespoke "when dart hits" hat instead of `when this sprite clicked` (rejected — it forks the block set for no gain, since a hit is a click).

*Consequences:* `mouse down?` is a click rather than a hold. The pointer retains the last hit position. The hardware reports panel pixels in `0..=127` on each axis, covering only the main panel. Stretching that square over the full 160 rows would misalign hits with displayed targets.
