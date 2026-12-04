import { type NewBlock, type ScratchManifest, appendBlock, insertIntoMouth, insertReporterIntoInput, insertTopLevel } from "./edit";

/**
 * Where a dragged block lands.
 *
 * `BlockSurface` tags every bar it draws `after:<blockId>` and every mouth
 * `mouth:<blockId>:<inputName>`, so the element under the pointer is the answer
 * to "where does this attach" — the browser has already done the hit test. A
 * pointer over bare canvas is a free drop, and a drop that names a block this
 * sprite does not hold falls back to one, so a drag never quietly disappears.
 */
export function applyDrop(
  manifest: ScratchManifest,
  target: string,
  spec: NewBlock,
  drop: string | null,
  at: { x: number; y: number },
): string | null {
  if (drop?.startsWith("after:")) {
    const placed = appendBlock(manifest, target, drop.slice("after:".length), spec);
    if (placed) return placed;
  }
  if (drop?.startsWith("mouth:")) {
    const [, blockId, inputName] = drop.split(":");
    if (blockId && inputName) {
      const placed = insertIntoMouth(manifest, target, blockId, inputName, spec);
      if (placed) return placed;
    }
  }
  if (drop?.startsWith("input:")) {
    const [, blockId, inputName] = drop.split(":");
    if (blockId && inputName) {
      const placed = insertReporterIntoInput(manifest, target, blockId, inputName, spec);
      if (placed) return placed;
    }
  }
  return insertTopLevel(manifest, target, spec, at.x, at.y);
}
