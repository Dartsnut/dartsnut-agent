import { expect, it } from "vitest";
import { zoomAt } from "./artworkCamera";
it("keeps the artwork pixel under the pointer while zooming off-stage", () => {
  expect(zoomAt({ x: -40, y: 30, zoom: 2 }, 2, { x: 60, y: 10 }, 1)).toEqual({ x: -140, y: 50, zoom: 4 });
  expect(zoomAt({ x: -40, y: 30, zoom: 2 }, 0.1, { x: 60, y: 10 }, 1)).toEqual({ x: 10, y: 20, zoom: 1 });
});
