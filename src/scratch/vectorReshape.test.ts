import { describe, expect, it } from "vitest";
import { geometryScope } from "./vectorGeometry";
import { editReshapePath, normalizeReshapePath, reshapePathData } from "./vectorReshape";

const scope = geometryScope();
const path = (d: string) => new scope.Path({ pathData: d, insert: false });

function points(d: string) {
  return path(d).segments.map(({ point }) => [point.x, point.y]);
}

describe("editable SVG contours", () => {
  it("splits a cubic without changing the open contour", () => {
    const shape = path("M0 0C0 16 24 16 24 0");
    const inserted = editReshapePath(shape, { type: "insert", curve: 0, time: 0.5 });
    const saved = path(reshapePathData([shape]));
    expect(inserted).toBe(1);
    expect(saved.closed).toBe(false);
    expect(saved.segments[1].point).toMatchObject({ x: 12, y: 12 });
    expect(saved.curves.map(({ values }) => values)).toEqual([
      [0, 0, 0, 8, 6, 12, 12, 12], [12, 12, 18, 12, 24, 8, 24, 0],
    ]);
  });

  it("moves multiple corners without disturbing neighbouring Bézier controls", () => {
    const shape = path("M10 10C10 0 30 0 30 10L30 30L10 30Z");
    editReshapePath(shape, { type: "move", nodes: [2, 3], delta: { x: 5, y: 8 } });
    const saved = reshapePathData([shape]);
    expect(points(saved)).toEqual([[10, 10], [30, 10], [35, 38], [15, 38]]);
    expect(path(saved).curves[0].values).toEqual([10, 10, 10, 0, 30, 0, 30, 10]);
    expect(path(saved).closed).toBe(true);
  });

  it("moves linked handles without changing the opposite length and breaks the link with Alt", () => {
    const d = "M0 0C0 0 14 10 20 10C30 10 40 0 40 0";
    const linked = path(d), independent = path(d);
    for (const [shape, separate] of [[linked, false], [independent, true]] as const) {
      editReshapePath(shape, { type: "handle", node: 1, side: "out", delta: { x: -10, y: -10 }, separate });
    }
    expect(path(reshapePathData([linked])).curves.map(({ values }) => values)).toEqual([
      [0, 0, 0, 0, 20, 16, 20, 10], [20, 10, 20, 0, 40, 0, 40, 0],
    ]);
    expect(path(reshapePathData([independent])).curves[0].values).toEqual([0, 0, 0, 0, 14, 10, 20, 10]);
  });

  it("keeps an untouched elliptical arc native after editing a point in the same contour", () => {
    const d = "M10 10a8 6 22 0120 5l7 9-17 8z";
    const { data, arcs } = normalizeReshapePath(scope, d);
    const shape = path(data);
    editReshapePath(shape, { type: "move", nodes: [shape.segments.length - 1], delta: { x: -2, y: 5 } });
    const saved = reshapePathData([shape], arcs);
    expect(saved).toContain("A8 6 22 0 1 30 15");
    expect(saved).toMatch(/L18 37Z$/);
  });
});
