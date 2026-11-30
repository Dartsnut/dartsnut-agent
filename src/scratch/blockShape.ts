/**
 * The silhouette a block is drawn with.
 *
 * scratch-blocks draws every block as an SVG path; this editor draws the same
 * silhouette as a CSS `clip-path` over a solid fill, so a notch is a real hole:
 * the tab of the block above shows through it and the two blocks read as joined.
 * The numbers are scratch-blocks' own (`NOTCH_START_PADDING`, `NOTCH_WIDTH`,
 * `NOTCH_HEIGHT`, `STATEMENT_INPUT_EDGE_WIDTH`), scaled to this editor's row
 * height — a 20px notch 4px deep starting 12px in, and a 16px statement mouth.
 */
export type BlockEdge =
  /** A plain edge. */
  | { kind: "flat" }
  /** The dome of a hat block, which replaces the top edge and its corners. */
  | { kind: "hat" }
  /** A groove cut into this edge, where the tab of the neighbouring piece sits. */
  | { kind: "notch"; x: number };

export const NOTCH_X = 12;
export const NOTCH_SPAN = 20;
export const NOTCH_DEPTH = 4;
export const NOTCH_RUN = 5;
export const MOUTH_INDENT = 16;
/** scratch-blocks corners are 4px against a 48px row; ours are 3 against 28. */
export const CORNER_RADIUS = 3;

export function blockOutline({
  top,
  bottom,
  roundTop = CORNER_RADIUS,
  roundBottom = CORNER_RADIUS,
}: {
  top: BlockEdge;
  bottom: BlockEdge;
  roundTop?: number;
  roundBottom?: number;
}): string {
  const points: string[] = [];
  const at = (x: string, y: string) => points.push(`${x} ${y}`);
  const px = (n: number) => `${n}px`;
  const right = (n = 0) => (n > 0 ? `calc(100% - ${n}px)` : "100%");
  const bar = (n = 0) => right(n);

  // Down the left edge and across the top, left to right.
  if (top.kind === "hat") {
    at("0px", px(10));
    at(px(6), px(6));
    at(px(14), px(2));
    at(px(26), "0px");
    at(px(48), "0px");
  } else {
    if (roundTop > 0) {
      at("0px", px(roundTop));
      at(px(roundTop), "0px");
    } else {
      at("0px", "0px");
    }
    if (top.kind === "notch") {
      at(px(top.x), "0px");
      at(px(top.x + NOTCH_RUN), px(NOTCH_DEPTH));
      at(px(top.x + NOTCH_SPAN - NOTCH_RUN), px(NOTCH_DEPTH));
      at(px(top.x + NOTCH_SPAN), "0px");
    }
  }
  if (roundTop > 0) {
    at(right(roundTop), "0px");
    at("100%", px(roundTop));
  } else {
    at("100%", "0px");
  }

  // Down the right edge and along the bottom, right to left.
  at("100%", bar(roundBottom));
  at(right(roundBottom), bar());
  if (bottom.kind === "notch") {
    at(px(bottom.x + NOTCH_SPAN), bar());
    at(px(bottom.x + NOTCH_SPAN - NOTCH_RUN), bar(NOTCH_DEPTH));
    at(px(bottom.x + NOTCH_RUN), bar(NOTCH_DEPTH));
    at(px(bottom.x), bar());
  }
  at(px(roundBottom), bar());
  if (roundBottom > 0) at("0px", bar(roundBottom));

  return `polygon(${points.join(", ")})`;
}
