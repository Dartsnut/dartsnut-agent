import { expect, it } from "vitest";
import { bitmapResize } from "./bitmapSelectionPixels";

it("keeps the aspect at corners unless Shift is held, and moves one side independently", () => {
  const patch = { x: 8, y: 4, width: 20, height: 10 };
  expect(bitmapResize(patch, "se", { x: 10, y: 1 }, false, false).bounds).toEqual({ x: 8, y: 4, width: 30, height: 15 });
  expect(bitmapResize(patch, "se", { x: 10, y: 1 }, true, false).bounds).toEqual({ x: 8, y: 4, width: 30, height: 11 });
  expect(bitmapResize(patch, "w", { x: 25, y: 9 }, false, false)).toEqual({
    bounds: { x: 28, y: 4, width: 5, height: 10 }, flipX: true, flipY: false,
  });
});
