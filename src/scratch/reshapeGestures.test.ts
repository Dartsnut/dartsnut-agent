import { expect, it } from "vitest";
import { geometryScope } from "./vectorGeometry";
import { empty, findHit, updateDrag, type Drag } from "./reshapeGestures";
import type { ReshapeShape } from "./vectorReshape";

it("selects a visible anchor through an overlapping object and edits only that anchor", () => {
  const scope = geometryScope();
  const shape = (x: number, y: number, width: number, height: number) => {
    const path = new scope.Path.Rectangle({ rectangle: [x, y, width, height], insert: false });
    const matrix = { a: 1, b: 0, c: 0, d: 1, inverse() { return this; } };
    return { geometry: path, projected: path, paint: { stroke: "none", fill: "black" }, toSource: matrix } as unknown as ReshapeShape;
  };
  const shapes = [shape(10, 10, 20, 20), shape(0, 0, 40, 40)];
  const selected = new Map([[0, new Set(["0:1"])]]);
  const point = shapes[0].projected instanceof scope.Path ? shapes[0].projected.segments[1].point : new scope.Point(0, 0);
  expect(findHit(shapes, empty, point, 2)).toEqual({ shape: 1, type: "body" });
  const hit = findHit(shapes, selected, point, 2);
  expect(hit).toEqual({ shape: 0, type: "node", node: { contour: 0, index: 1 } });
  const drag: Drag = { id: 1, start: point, client: point, current: { x: point.x + 7, y: point.y + 5 },
    hit, before: selected, selected, moved: true, duplicate: false, separate: false, double: false,
    modifiers: { shiftKey: true, altKey: false } };
  const edited = updateDrag(scope, shapes, drag).changes[0].geometry;
  expect(edited instanceof scope.Path && edited.segments[1].point.x).toBeCloseTo(point.x + 6);
  expect(edited instanceof scope.Path && edited.segments[1].point.y).toBeCloseTo(point.y + 6);
});

it("moves artwork by whole native pixels, not screen pixels or fractional source units", () => {
  const scope = geometryScope();
  const selected = new Map([[0, new Set<string>()]]);
  const drag: Drag = { id: 2, start: { x: 10.1, y: 6 }, client: { x: 0, y: 0 }, current: { x: 10.9, y: 5.2 },
    hit: { type: "body", shape: 0 }, before: selected, selected, moved: true, duplicate: false, separate: false,
    double: false, modifiers: { shiftKey: false, altKey: false } };
  const path = new scope.Path({ segments: [[1.25, 4], [20.25, 8]], insert: false });
  const shapes = [{ geometry: path, projected: path } as unknown as ReshapeShape];
  expect(updateDrag(scope, shapes, drag, 2).changes).toEqual([]);
  drag.current = { x: 11.4, y: 2.4 };
  expect(updateDrag(scope, shapes, drag, 2).changes[0].translation).toEqual({ x: 2, y: -4 });
});

it("adds the crossed edge endpoints when a marquee contains no anchor", () => {
  const scope = geometryScope();
  const projected = new scope.Path({ segments: [[0, 8], [30, 8]], insert: false });
  const drag: Drag = { id: 1, start: { x: 14, y: 4 }, client: { x: 14, y: 4 }, current: { x: 17, y: 14 },
    hit: null, before: empty, selected: empty, moved: true, duplicate: false, separate: false, double: false,
    modifiers: { shiftKey: false, altKey: false } };
  expect([...updateDrag(scope, [{ projected } as unknown as ReshapeShape], drag).selection.get(0) ?? []]).toEqual(["0:0", "0:1"]);
});
