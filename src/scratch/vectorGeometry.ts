import paper from "paper";
import { inkVisible, type PaintInk } from "./paintInk";
import type { VectorPlacement } from "./vectorSvg";

export type VectorPoint = Readonly<{ x: number; y: number }>;
export type VectorTool = "brush" | "eraser" | "fill" | "line" | "rectangle" | "ellipse";
export type VectorStyle = Readonly<{ fill: string; stroke: string; fillInk?: PaintInk; strokeInk?: PaintInk; strokeWidth: number; brushSize: number; eraserSize: number }>;
export type VectorModifiers = Readonly<{ shift: boolean; alt: boolean }>;
type DrawingTool = Exclude<VectorTool, "eraser" | "fill">;

export function geometryScope() {
  const scope = new paper.PaperScope();
  scope.setup(new scope.Size(1, 1));
  return scope;
}

/** A swept round nib as an ordinary filled Bézier outline (not a mask). */
export function strokeRegion(scope: paper.PaperScope, points: readonly VectorPoint[], size: number): paper.PathItem {
  const radius = size / 2;
  if (points.length === 1) return new scope.Path.Circle({ center: points[0], radius, insert: false });
  const centre = new scope.Path({ segments: [...points], insert: false });
  if (points.length > 2) {
    // Smooth integer mouse samples before sweeping, without rounding intentional corners away.
    centre.simplify(0.35);
    centre.flatten(0.12);
  }
  const pieces: paper.PathItem[] = [];
  for (let i = 1; i < centre.segments.length; ++i) {
    const from = centre.segments[i - 1].point;
    const to = centre.segments[i].point;
    const along = to.subtract(from).normalize(radius);
    if (along.isZero()) continue;
    const side = along.rotate(90, [0, 0]);
    const capsule = new scope.Path({ insert: false });
    capsule.add(from.add(side), to.add(side));
    capsule.arcTo(to.add(along), to.subtract(side));
    capsule.lineTo(from.subtract(side));
    capsule.arcTo(from.subtract(along), from.add(side));
    capsule.closePath();
    pieces.push(capsule);
  }
  if (pieces.length === 0) return new scope.Path.Circle({ center: points[0], radius, insert: false });
  // Balanced unions avoid walking the entire outline for every short input sample.
  for (let stride = 1; stride < pieces.length; stride *= 2) {
    for (let i = 0; i + stride < pieces.length; i += stride * 2) {
      pieces[i] = pieces[i].unite(pieces[i + stride], { insert: false });
    }
  }
  return pieces[0];
}

/** Outline a native SVG stroke before subtraction, retaining open strokes and their caps. */
export function strokeOutline(scope: paper.PaperScope, geometry: paper.PathItem, width: number, cap: string, join: string, miterLimit: number): paper.PathItem {
  const radius = width / 2;
  const pieces: paper.PathItem[] = [];
  const polygon = (points: paper.Point[]) => pieces.push(new scope.Path({ segments: points, closed: true, insert: false }));
  const disk = (center: paper.Point) => pieces.push(new scope.Path.Circle({ center, radius, insert: false }));
  const flat = geometry.clone({ insert: false }) as paper.PathItem;
  flat.flatten(0.025);
  const paths = flat instanceof scope.Path ? [flat] : flat.children as paper.Path[];
  for (const path of paths) {
    const points = path.segments.map((segment) => segment.point);
    const count = points.length, edges = path.closed ? count : count - 1;
    const directions = [];
    for (let i = 0; i < edges; ++i) {
      const along = points[(i + 1) % count].subtract(points[i]).normalize();
      directions.push(along);
      if (along.isZero()) continue;
      const side = along.rotate(90, [0, 0]).multiply(radius);
      let start = points[i], end = points[(i + 1) % count];
      if (!path.closed && cap === "square") {
        if (i === 0) start = start.subtract(along.multiply(radius));
        if (i === edges - 1) end = end.add(along.multiply(radius));
      }
      polygon([start.add(side), end.add(side), end.subtract(side), start.subtract(side)]);
    }
    for (let i = 0; i < count; ++i) {
      const point = points[i];
      if (!path.closed && (i === 0 || i === count - 1)) {
        if (cap === "round") disk(point);
        continue;
      }
      const before = directions[(i + edges - 1) % edges], after = directions[i];
      const turn = before.cross(after);
      if (join === "round") {
        if (Math.abs(turn) > 1e-8 || before.dot(after) < 0) disk(point);
      } else if (Math.abs(turn) > 1e-8) {
        const angle = turn > 0 ? -90 : 90;
        const a = before.rotate(angle, [0, 0]), b = after.rotate(angle, [0, 0]);
        const mid = a.add(b).normalize(), factor = 1 / mid.dot(a);
        const corners = [point, point.add(a.multiply(radius))];
        if (join === "miter" && factor <= miterLimit) corners.push(point.add(mid.multiply(radius * factor)));
        corners.push(point.add(b.multiply(radius)));
        polygon(corners);
      }
    }
  }
  for (let span = 1; span < pieces.length; span *= 2) {
    for (let i = 0; i + span < pieces.length; i += span * 2) pieces[i] = pieces[i].unite(pieces[i + span], { insert: false });
  }
  return pieces[0] ?? new scope.Path({ insert: false });
}

/** Separate disconnected cut-outs without detaching holes from their enclosing shapes. */
export function vectorParts(scope: paper.PaperScope, geometry: paper.PathItem): string[] {
  if (geometry.isEmpty()) return [];
  if (geometry instanceof scope.Path) return [geometry.pathData];
  const contours = (geometry.children as paper.Path[]).map((path) => ({
    path, area: Math.abs(path.area), bounds: path.bounds, depth: 0, part: 0,
  })).sort((a, b) => b.area - a.area);
  const parts: string[] = [];
  for (let i = 0; i < contours.length; ++i) {
    const contour = contours[i];
    for (let j = i - 1; j >= 0; --j) {
      const parent = contours[j];
      if (!parent.bounds.contains(contour.bounds) || !parent.path.contains(contour.path.interiorPoint)) continue;
      contour.depth = parent.depth + 1;
      contour.part = parent.part;
      break;
    }
    if (contour.depth % 2 === 0) {
      contour.part = parts.length;
      parts.push(contour.path.pathData);
    } else {
      parts[contour.part] += contour.path.pathData;
    }
  }
  return parts;
}

/** Project a pointer onto the native grid, not the zoomed viewport or the SVG viewBox.
 * Odd-width strokes straddle a pixel centre so their edges land on pixel boundaries. */
export function snapVectorPoint(point: VectorPoint, { pivot, resolution }: VectorPlacement, width = 0): VectorPoint {
  const offset = width % 2 ? 0.5 : 0;
  const snap = (value: number, origin: number) =>
    origin + (Math.round((value - origin) / resolution - offset) + offset) * resolution;
  return { x: snap(point.x, pivot.x), y: snap(point.y, pivot.y) };
}

/** Snap displacement rather than imported geometry, retaining the original grab offset. */
export function vectorDelta(dx: number, dy: number, resolution: number, constrain: boolean): VectorPoint {
  if (constrain) {
    const octant = Math.round(Math.atan2(dy, dx) / (Math.PI / 4));
    if (octant % 2) {
      const leg = Math.round((Math.abs(dx) + Math.abs(dy)) / (2 * resolution)) * resolution;
      return { x: Math.sign(dx) * leg, y: Math.sign(dy) * leg };
    }
    if (octant % 4) dx = 0;
    else dy = 0;
  }
  return { x: Math.round(dx / resolution) * resolution, y: Math.round(dy / resolution) * resolution };
}

export function markBounds(start: VectorPoint, end: VectorPoint, { shift, alt }: VectorModifiers, resolution = 1) {
  let dx = end.x - start.x, dy = end.y - start.y;
  if (shift) {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    dx = (Math.sign(dx) || 1) * side;
    dy = (Math.sign(dy) || 1) * side;
  }
  if (alt) {
    const rx = Math.round(Math.abs(dx) / (2 * resolution)) * resolution;
    const ry = Math.round(Math.abs(dy) / (2 * resolution)) * resolution;
    return { x: start.x - rx, y: start.y - ry, width: 2 * rx, height: 2 * ry };
  }
  return { x: Math.min(start.x, start.x + dx), y: Math.min(start.y, start.y + dy), width: Math.abs(dx), height: Math.abs(dy) };
}

export function lineEnds(start: VectorPoint, end: VectorPoint, { shift }: VectorModifiers, resolution = 1): readonly [VectorPoint, VectorPoint] {
  if (!shift) return [start, end];
  const at = vectorDelta(end.x - start.x, end.y - start.y, resolution, true);
  return [start, { x: start.x + at.x, y: start.y + at.y }];
}

export type VectorMark = { geometry: paper.PathItem; fill: PaintInk; stroke: PaintInk; strokeWidth: number };

export function createVectorMark(scope: paper.PaperScope, tool: DrawingTool, points: readonly VectorPoint[], style: VectorStyle, modifiers: VectorModifiers, resolution = 1): VectorMark | null {
  const start = points[0], end = points[points.length - 1];
  const fill = style.fillInk ?? style.fill, stroke = style.strokeInk ?? style.stroke;
  const strokeWidth = inkVisible(stroke) ? style.strokeWidth : 0;
  if (tool === "brush") {
    return !inkVisible(style.fill) ? null : { geometry: strokeRegion(scope, points, style.brushSize), fill: style.fill, stroke: "none", strokeWidth: 0 };
  }
  if (tool === "line") {
    if (!strokeWidth || (start.x === end.x && start.y === end.y)) return null;
    return { geometry: new scope.Path({ segments: [...lineEnds(start, end, modifiers, resolution)], insert: false }), fill: "none", stroke, strokeWidth };
  }
  const bounds = markBounds(start, end, modifiers, resolution);
  if (!bounds.width || !bounds.height || (!inkVisible(fill) && !strokeWidth)) return null;
  const shape = { rectangle: new scope.Rectangle(bounds), insert: false };
  return { geometry: tool === "rectangle" ? new scope.Path.Rectangle(shape) : new scope.Path.Ellipse(shape), fill, stroke, strokeWidth: style.strokeWidth };
}
