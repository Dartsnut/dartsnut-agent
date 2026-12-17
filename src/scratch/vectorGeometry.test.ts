import { describe, expect, it } from "vitest";
import { createVectorMark, geometryScope, strokeRegion, vectorParts } from "./vectorGeometry";

const geometry = geometryScope();
const style = { fill: "#8040ff", stroke: "none", strokeWidth: 0, brushSize: 8, eraserSize: 6 };
const start = { x: 12, y: 14 };
const end = { x: 21, y: 10 };

describe("vector gestures", () => {
  it("draws a circle from the centre when Shift and Alt are held", () => {
    const mark = createVectorMark(geometry, "ellipse", [start, end], style, { shift: true, alt: true });
    expect(mark?.geometry.bounds).toMatchObject({ x: 7.5, y: 9.5, width: 9, height: 9 });
  });

  it("projects a constrained line onto the nearest 45-degree direction", () => {
    const mark = createVectorMark(geometry, "line", [start, { x: 50, y: 32 }], { ...style, stroke: "black", strokeWidth: 1 }, { shift: true, alt: false });
    expect(mark?.geometry.bounds.height).toBeCloseTo(28);
    expect(mark?.geometry.bounds.width).toBeCloseTo(28);
  });

  it("paints a round mark on a click and a continuous outline on a sparse drag", () => {
    const click = createVectorMark(geometry, "brush", [start], style, { shift: false, alt: false });
    expect(click?.geometry.bounds).toMatchObject({ x: 8, y: 10, width: 8, height: 8 });
    const drag = strokeRegion(geometry, [start, { x: 62, y: 14 }], 8);
    expect(drag.contains([42, 16])).toBe(true);
    expect(drag.contains([42, 19])).toBe(false);
  });

  it("keeps an erased hole with its own piece but permits filling the other piece separately", () => {
    const square = new geometry.Path.Rectangle({ rectangle: [0, 0, 40, 24], insert: false });
    const cut = strokeRegion(geometry, [{ x: 20, y: -4 }, { x: 20, y: 28 }], 6);
    const hole = strokeRegion(geometry, [{ x: 8, y: 12 }], 6);
    const remaining = square.subtract(cut, { insert: false }).subtract(hole, { insert: false });
    const pieces = vectorParts(geometry, remaining).map((data) => geometry.PathItem.create(data));
    const left = pieces.find((part) => part.contains([4, 12]));
    expect(left?.contains([8, 12])).toBe(false);
    expect(left?.contains([34, 12])).toBe(false);
    expect(pieces.some((part) => part.contains([34, 12]))).toBe(true);
  });
});
