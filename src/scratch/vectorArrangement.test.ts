import { expect, it } from "vitest";
import { reorderLayers } from "./vectorArrangement";
it("moves selected objects over one other layer without reversing them", () => {
  const layers = ["background", "A", "B", "frame", "C", "caption"];
  const selection = new Set(["A", "B", "C"]);
  expect(reorderLayers(layers, selection, "forward")).toEqual(["background", "frame", "A", "B", "caption", "C"]);
  expect(reorderLayers(layers, selection, "front")).toEqual(["background", "frame", "caption", "A", "B", "C"]);
});
