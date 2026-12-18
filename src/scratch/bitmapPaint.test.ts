import { expect, it } from "vitest";
import { visitBitmapRegion } from "./bitmapPaint";

it("distinguishes a connected patch from replacement without revisiting earlier fills", () => {
  const pixels = Uint32Array.of(1, 0, 1, 0, 1, 1, 1, 1, 0);
  const painted = new Set<number>();
  const seed = (index: number, replace: boolean) => visitBitmapRegion(pixels, 3, index, replace,
    (i) => !painted.has(i), (i) => { painted.add(i); });
  seed(0, false);
  expect([...painted]).toEqual([0]);
  seed(2, false);
  expect([...painted].sort()).toEqual([0, 2, 4, 5, 6, 7]);
  seed(3, true);
  expect([...painted].sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
});
