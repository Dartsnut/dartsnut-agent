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
/** The hat's dome, before it flattens into the top edge. */
export const HAT_WIDTH = 56;
export const HAT_HEIGHT = 10;
/**
 * Half of scratch-blocks' hat curve (`START_HAT_PATH`, a cubic 96 wide and 16
 * tall), sampled and scaled to this row: x as a fraction of the dome's width,
 * y in px down from its peak. Four samples are enough at 12px text; the ramp a
 * single pair of points gave was the one thing that did not read as a hat.
 */
const HAT_CURVE: Array<[number, number]> = [
  [0, HAT_HEIGHT],
  [0.102, 7.65],
  [0.214, 5.6],
  [0.459, 2.5],
  [0.59, 1.41],
  [0.725, 0.63],
  [1, 0],
];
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
    // The dome's width is a custom property so a narrow block's dome stops at
    // its own corner instead of running past it.
    const dome = (fraction: number) => (fraction === 0 ? "0px" : `calc(var(--sb-hat-w) * ${fraction})`);
    for (const [fraction, y] of HAT_CURVE) at(dome(fraction), px(y));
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
