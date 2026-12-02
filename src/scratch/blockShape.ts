/**
 * The silhouette a block is drawn with.
 *
 * scratch-blocks draws every block as an SVG path; this editor draws the same
 * silhouette as a CSS `clip-path` over a solid fill, so a notch is a real hole:
 * the tab of the block above shows through it and the two blocks read as joined.
 * Dimensions use Scratch GUI's default zoom (0.675) over Scratch Blocks' grid.
 */
export type BlockEdge =
  /** A plain edge. */
  | { kind: "flat" }
  /** The dome of a hat block, which replaces the top edge and its corners. */
  | { kind: "hat" }
  /** A groove cut into this edge, where the tab of the neighbouring piece sits. */
  | { kind: "notch"; x: number };

const scale = (px: number) => Math.round(px * 675) / 1000;
export const NOTCH_X = scale(12);
export const HAT_WIDTH = scale(96);
export const HAT_HEIGHT = scale(16.5);
// Sample the cubic from (0, 0) to (96, 0) with controls (25, -22), (71, -22).
const HAT_CURVE = Array.from({ length: 13 }, (_, step) => {
  const t = step / 12;
  const u = 1 - t;
  return [
    (75 * u * u * t + 213 * u * t * t + 96 * t ** 3) / 96,
    scale(16.5 - 66 * u * t),
  ];
});
export const NOTCH_SPAN = scale(36);
export const NOTCH_DEPTH = scale(8);
export const MOUTH_INDENT = scale(16);
export const CORNER_RADIUS = scale(4);
const NOTCH = [
  [0, 0], [2.375, 0.625], [4, 2], [8, 6], [9.625, 7.375], [12, 8],
  [24, 8], [26.375, 7.375], [28, 6], [32, 2], [33.625, 0.625], [36, 0],
].map(([x, y]) => [scale(x), scale(y)]);

export const TAB_OUTLINE = `polygon(0 0, 100% 0, ${NOTCH.slice().reverse().map(([x, y]) => `${x}px ${y + 1}px`).join(", ")})`;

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
  const arc = (r: number) => Math.round(r * (1 - Math.SQRT1_2) * 1000) / 1000;

  // Down the left edge and across the top, left to right.
  if (top.kind === "hat") {
    // The dome's width is a custom property so a narrow block's dome stops at
    // its own corner instead of running past it.
    const dome = (fraction: number) => (fraction === 0 ? "0px" : `calc(var(--sb-hat-w) * ${fraction})`);
    for (const [fraction, y] of HAT_CURVE) at(dome(fraction), px(y));
  } else {
    if (roundTop > 0) {
      at("0px", px(roundTop));
      at(px(arc(roundTop)), px(arc(roundTop)));
      at(px(roundTop), "0px");
    } else {
      at("0px", "0px");
    }
    if (top.kind === "notch") {
      for (const [x, y] of NOTCH) at(px(Math.round((top.x + x) * 1000) / 1000), px(y));
    }
  }
  if (roundTop > 0) {
    at(right(roundTop), "0px");
    at(right(arc(roundTop)), px(arc(roundTop)));
    at("100%", px(roundTop));
  } else {
    at("100%", top.kind === "hat" ? px(HAT_HEIGHT) : "0px");
  }

  // Down the right edge and along the bottom, right to left.
  at("100%", bar(roundBottom));
  if (roundBottom > 0) at(right(arc(roundBottom)), bar(arc(roundBottom)));
  at(right(roundBottom), bar());
  if (bottom.kind === "notch") {
    for (let i = NOTCH.length - 1; i >= 0; i -= 1) {
      const [x, y] = NOTCH[i];
      at(px(Math.round((bottom.x + x) * 1000) / 1000), bar(y));
    }
  }
  at(px(roundBottom), bar());
  if (roundBottom > 0) {
    at(px(arc(roundBottom)), bar(arc(roundBottom)));
    at("0px", bar(roundBottom));
  }

  return `polygon(${points.join(", ")})`;
}
