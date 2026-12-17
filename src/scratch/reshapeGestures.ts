import type paper from "paper";
import { projectOctant, type VectorPoint } from "./vectorGeometry";
import { editReshapePath, localDelta, pathContours, reshapePathData, type ReshapeChange, type ReshapeShape } from "./vectorReshape";

export type Selection = ReadonlyMap<number, ReadonlySet<string>>;
export type Bounds = VectorPoint & { width: number; height: number };
type Node = { contour: number; index: number };
export type Hit = { shape: number } & ({ type: "body" } | { type: "node"; node: Node } | { type: "handle"; node: Node; side: "in" | "out" } | { type: "edge"; contour: number; curve: number; time: number });
type Modifiers = { shiftKey: boolean; altKey: boolean };
export type Drag = {
  id: number; start: VectorPoint; client: VectorPoint; current: VectorPoint; hit: Hit | null; before: Selection; selected: Selection;
  moved: boolean; duplicate: boolean; separate: boolean; double: boolean; modifiers: Modifiers;
};
export type Update = { changes: ReshapeChange[]; selection: Selection };
export const empty: Selection = new Map();
export const noNodes: ReadonlySet<string> = new Set();
export const arrow: Record<string, readonly [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
export const nodeKey = ({ contour, index }: Node) => `${contour}:${index}`;
export const distance = (a: VectorPoint, b: VectorPoint) => Math.hypot(a.x - b.x, a.y - b.y);
export const boxBetween = (a: VectorPoint, b: VectorPoint): Bounds => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });
export const allNodes = (shape: ReshapeShape) => new Set(pathContours(shape.geometry)
  .flatMap((path, contour) => path.segments.map((_, index) => nodeKey({ contour, index }))));

export function showHandles(paths: readonly paper.Path[], nodes: ReadonlySet<string>) {
  return nodes.size > 0 && nodes.size < paths.reduce((total, path) => total + path.segments.length, 0);
}

export function findHit(shapes: readonly ReshapeShape[], selection: Selection, at: paper.Point, radius: number): Hit | null {
  // Selected points and handles must remain reachable even through other shapes.
  for (const hitType of ["node", "handle"] as const) {
    let distanceToHit = radius;
    let result: Hit | null = null;
    for (const [shape, selected] of selection) {
      const paths = pathContours(shapes[shape].projected);
      if (hitType === "handle" && !showHandles(paths, selected)) continue;
      paths.forEach((path, contour) => path.segments.forEach((segment, index) => {
        const node = { contour, index };
        if (hitType === "node") {
          const d = distance(at, segment.point);
          if (d < distanceToHit) { distanceToHit = d; result = { shape, type: "node", node }; }
        } else if (selected.has(nodeKey(node))) {
          for (const side of ["in", "out"] as const) {
            const tangent = side === "in" ? segment.handleIn : segment.handleOut;
            if (tangent.isZero()) continue;
            const d = distance(at, segment.point.add(tangent));
            if (d < distanceToHit) { distanceToHit = d; result = { shape, type: "handle", node, side }; }
          }
        }
      }));
    }
    if (result) return result;
  }
  for (const active of [true, false]) {
    for (let shape = shapes.length - 1; shape >= 0; --shape) {
      if (active && !selection.has(shape)) continue;
      const object = shapes[shape];
      const paths = pathContours(object.projected);
      const { a, b, c, d } = object.toSource;
      const width = object.paint.stroke === "none" ? 0 : (parseFloat(object.paint["stroke-width"]) || 0) * Math.max(Math.hypot(a, c), Math.hypot(b, d));
      const tolerance = radius + (active ? 0 : width / 2);
      if (!object.projected.bounds.expand(tolerance * 2).contains(at)) continue;
      let hit: Hit | null = null, nearest = tolerance;
      paths.forEach((path, contour) => {
        const location = path.getNearestLocation(at);
        if (location && location.distance < nearest) {
          nearest = location.distance;
          hit = active ? { shape, type: "edge", contour, curve: location.index, time: location.time } : { shape, type: "body" };
        }
      });
      if (hit) return hit;
      if (!active && (object.paint.fill !== "none" || paths.some((path) => path.closed)) && object.projected.contains(at)) return { shape, type: "body" };
    }
  }
  return null;
}

export function selectPoint(before: Selection, shape: number, node: Node, additive: boolean, toggle = false): Selection {
  const next = new Map(additive ? before : empty);
  const nodes = new Set(additive ? before.get(shape) : undefined);
  const key = nodeKey(node);
  if (toggle && nodes.has(key)) nodes.delete(key);
  else nodes.add(key);
  next.set(shape, nodes);
  return next;
}

function changedGeometry(shape: ReshapeShape, geometry: paper.PathItem): ReshapeChange[] {
  return reshapePathData(pathContours(geometry), shape.arcs) !== reshapePathData(pathContours(shape.geometry), shape.arcs) ? [{ shape, geometry }] : [];
}

export function editSelected(shapes: readonly ReshapeShape[], selection: Selection, operation: "move" | "corner" | "curve" | "delete", delta?: VectorPoint) {
  const changes: ReshapeChange[] = [];
  const hasNodes = Array.from(selection.values()).some((nodes) => nodes.size);
  for (const [index, picked] of selection) {
    const shape = shapes[index];
    if (!picked.size) {
      if (!hasNodes && operation === "move" && delta) changes.push({ shape, translation: delta });
      if (!hasNodes && operation === "delete") changes.push({ shape, remove: true });
      continue;
    }
    const geometry = shape.geometry.clone({ insert: false });
    const local = delta && localDelta(shape.toSource, delta);
    pathContours(geometry).forEach((path, contour) => {
      const nodes = path.segments.flatMap((_, index) => picked.has(nodeKey({ contour, index })) ? [index] : []);
      if (nodes.length) editReshapePath(path, operation === "move" ? { type: "move", nodes, delta: local! } : { type: operation, nodes });
    });
    if (operation === "move") changes.push({ shape, geometry });
    else changes.push(...changedGeometry(shape, geometry));
  }
  return changes;
}

export function updateDrag(scope: paper.PaperScope, shapes: readonly ReshapeShape[], drag: Drag): Update {
  const { hit, selected, before, modifiers, moved, start, current } = drag;
  let delta = { x: current.x - start.x, y: current.y - start.y };
  if (moved && modifiers.shiftKey && hit?.type !== "handle") {
    delta = projectOctant(delta.x, delta.y);
  }
  const moving = moved && (delta.x !== 0 || delta.y !== 0);
  if (!hit) {
    if (!moved) return { changes: [], selection: modifiers.shiftKey ? before : empty };
    const bounds = new scope.Rectangle(boxBetween(start, current));
    const next = new Map(modifiers.shiftKey ? before : empty);
    let border: paper.Path | undefined;
    shapes.forEach((shape, i) => {
      if (!shape.projected.bounds.intersects(bounds)) return;
      const nodes = new Set(next.get(i));
      pathContours(shape.projected).forEach((path, contour) => {
        const enclosed = path.segments.filter(({ point }) => bounds.contains(point));
        const hits = new Set(enclosed.map(({ index }) => index));
        if (!hits.size && bounds.width && bounds.height && path.bounds.intersects(bounds)) {
          border ??= new scope.Path.Rectangle({ rectangle: bounds, insert: false });
          for (const { curve } of path.getIntersections(border)) {
            hits.add(curve.segment1.index);
            hits.add(curve.segment2.index);
          }
        }
        for (const index of hits) {
          const key = nodeKey({ contour, index });
          if (modifiers.shiftKey && nodes.has(key)) nodes.delete(key);
          else nodes.add(key);
        }
      });
      if (nodes.size || next.has(i)) next.set(i, nodes);
    });
    return { changes: [], selection: next };
  }
  const shape = shapes[hit.shape];
  if (hit.type === "body") {
    if (moving || drag.duplicate) return { selection: drag.duplicate ? empty : selected, changes: Array.from(selected.keys(), (index) => ({
      shape: shapes[index], translation: moving ? delta : undefined, duplicate: drag.duplicate,
    })) };
    const next = new Map(modifiers.shiftKey ? before : empty);
    if (drag.double) next.set(hit.shape, allNodes(shape));
    else if (modifiers.shiftKey && next.has(hit.shape)) next.delete(hit.shape);
    else next.set(hit.shape, noNodes);
    return { selection: next, changes: [] };
  }
  if (hit.type === "node") {
    if (moving) return { selection: selected, changes: editSelected(shapes, selected, "move", delta) };
    if (!moved && drag.double) return { selection: empty, changes: editSelected(shapes, selectPoint(empty, hit.shape, hit.node, false), "delete") };
    return { selection: selectPoint(before, hit.shape, hit.node, modifiers.shiftKey, modifiers.shiftKey && !moved), changes: [] };
  }
  const geometry = shape.geometry.clone({ insert: false });
  const selection = hit.type === "handle" ? selected : new Map(modifiers.shiftKey ? before : empty);
  if (hit.type === "handle") {
    if (moving) editReshapePath(pathContours(geometry)[hit.node.contour], {
      type: "handle", side: hit.side, node: hit.node.index, separate: drag.separate, delta: localDelta(shape.toSource, delta),
    });
    return { selection, changes: moving ? [{ shape, geometry }] : [] };
  }
  const contour = pathContours(geometry)[hit.contour];
  const inserted = editReshapePath(contour, { type: "insert", curve: hit.curve, time: hit.time });
  if (inserted === undefined) return { changes: [], selection };
  const next = new Map(selection);
  const nodes = new Set<string>();
  if (modifiers.shiftKey) {
    for (const key of before.get(hit.shape) ?? noNodes) {
      const [path, index] = key.split(":").map(Number);
      nodes.add(nodeKey({ contour: path, index: path === hit.contour && index >= inserted ? index + 1 : index }));
    }
  }
  nodes.add(nodeKey({ contour: hit.contour, index: inserted }));
  next.set(hit.shape, nodes);
  const changes: ReshapeChange[] = [{ shape, geometry }];
  if (moving) {
    const local = localDelta(shape.toSource, delta);
    pathContours(geometry).forEach((path, contour) => editReshapePath(path, { type: "move", delta: local,
      nodes: path.segments.flatMap((_, index) => nodes.has(nodeKey({ contour, index })) ? [index] : []),
    }));
    const others = new Map(next);
    others.delete(hit.shape);
    if (Array.from(others.values()).some((nodes) => nodes.size)) changes.push(...editSelected(shapes, others, "move", delta));
  }
  return { selection: next, changes };
}
