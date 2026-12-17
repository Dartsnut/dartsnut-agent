import { CornerDownRight, Scan, Spline, Trash2 } from "lucide-react";
import type paper from "paper";
import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import type { ArtworkSurface } from "./ArtworkViewport";
import type { VectorPoint } from "./vectorGeometry";
import { editReshapePath, localDelta, pathContours, renderReshape, reshapePathData, reshapeScene, type ReshapeChange, type ReshapeShape } from "./vectorReshape";
import type { VectorDocument, VectorFile } from "./vectorSvg";
import "./vectorReshape.css";

type Selection = ReadonlyMap<number, ReadonlySet<string>>;
type Bounds = VectorPoint & { width: number; height: number };
type Node = { contour: number; index: number };
type Hit = { shape: number } & ({ type: "body" } | { type: "node"; node: Node } | { type: "handle"; node: Node; side: "in" | "out" } | { type: "edge"; contour: number; curve: number; time: number });
type Modifiers = { shiftKey: boolean; altKey: boolean };
type Drag = {
  id: number; start: VectorPoint; client: VectorPoint; current: VectorPoint; hit: Hit | null; before: Selection; selected: Selection;
  moved: boolean; duplicate: boolean; separate: boolean; double: boolean; modifiers: Modifiers;
};
type Update = { changes: ReshapeChange[]; selection: Selection };
const empty: Selection = new Map();
const noNodes: ReadonlySet<string> = new Set();
const arrow: Record<string, readonly [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const nodeKey = ({ contour, index }: Node) => `${contour}:${index}`;
const distance = (a: VectorPoint, b: VectorPoint) => Math.hypot(a.x - b.x, a.y - b.y);
const boxBetween = (a: VectorPoint, b: VectorPoint): Bounds => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });
const allNodes = (shape: ReshapeShape) => new Set(pathContours(shape.geometry)
  .flatMap((path, contour) => path.segments.map((_, index) => nodeKey({ contour, index }))));

function showHandles(paths: readonly paper.Path[], nodes: ReadonlySet<string>) {
  return nodes.size > 0 && nodes.size < paths.reduce((total, path) => total + path.segments.length, 0);
}

function findHit(shapes: readonly ReshapeShape[], selection: Selection, at: paper.Point, radius: number): Hit | null {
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

function selectPoint(before: Selection, shape: number, node: Node, additive: boolean, toggle = false): Selection {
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

function editSelected(shapes: readonly ReshapeShape[], selection: Selection, operation: "move" | "corner" | "curve" | "delete", delta?: VectorPoint) {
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

function updateDrag(scope: paper.PaperScope, shapes: readonly ReshapeShape[], drag: Drag): Update {
  const { hit, selected, before, modifiers, moved, start, current } = drag;
  let delta = { x: current.x - start.x, y: current.y - start.y };
  if (moved && modifiers.shiftKey && hit?.type !== "handle") {
    const angle = Math.round(Math.atan2(delta.y, delta.x) / (Math.PI / 4)) * (Math.PI / 4);
    const x = Math.cos(angle), y = Math.sin(angle), length = delta.x * x + delta.y * y;
    delta = { x: x * length, y: y * length };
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

export function VectorPathReshape({ document, scope, surface, bounds, image, disabled, commit, report }: {
  document: VectorDocument; scope: paper.PaperScope; surface: ArtworkSurface; bounds: Bounds; image: string; disabled: boolean;
  commit: (file: VectorFile, origin: ArtworkSurface, onMember?: (member: string) => void) => Promise<boolean>;
  report: (error: unknown) => void;
}) {
  const { view, sourceSize, appearance } = surface;
  const area = useRef<HTMLDivElement>(null);
  const gesture = useRef<Drag>();
  const echo = useRef<{ member: string; selection: Selection }>();
  const click = useRef<{ time: number; shape: number; node?: string; point: VectorPoint }>();
  const loaded = useRef(document);
  const [pickedNodes, setSelection] = useState<Selection>(empty);
  const [draft, setPreview] = useState<Update>();
  const [box, setMarquee] = useState<Bounds>();
  const [hovered, setHover] = useState<Hit | null>(null);
  const current = loaded.current === document;
  const selection = current ? pickedNodes : empty;
  const preview = current ? draft : undefined;
  const marquee = current ? box : undefined;
  const hover = current ? hovered : null;
  const [unit, setUnit] = useState(1);
  const help = useId();
  const scene = useMemo(() => {
    if (document.hasActiveContent) return { shapes: [] };
    try { return { shapes: reshapeScene(document, scope) }; }
    catch (error) { return { shapes: [], error }; }
  }, [document, scope]);
  const { shapes } = scene;
  const blocked = disabled || Boolean(scene.error);
  const selected = preview?.selection ?? selection;
  const picked = Array.from(selected.values()).reduce((count, nodes) => count + nodes.size, 0);
  const previewImage = useMemo(() => preview?.changes.length
    ? `data:image/svg+xml,${encodeURIComponent(renderReshape(document, scope, preview.changes).xml)}` : undefined, [document, scope, preview]);

  function cancel() {
    const drag = gesture.current;
    if (!drag) return;
    gesture.current = undefined;
    if (area.current?.hasPointerCapture(drag.id)) area.current.releasePointerCapture(drag.id);
    setMarquee(undefined);
    setPreview(undefined);
  }

  useLayoutEffect(() => {
    cancel();
    loaded.current = document;
    setHover(null);
    click.current = undefined;
    setSelection(echo.current?.member === appearance.memberName ? echo.current.selection : empty);
    echo.current = undefined;
  }, [document, appearance.name, appearance.index]);
  useLayoutEffect(() => { if (blocked) cancel(); }, [blocked]);
  useLayoutEffect(() => {
    window.addEventListener("blur", cancel);
    return () => window.removeEventListener("blur", cancel);
  }, []);
  useLayoutEffect(() => { if (scene.error) report(scene.error); }, [scene.error]);
  useLayoutEffect(() => {
    const width = area.current?.getBoundingClientRect().width;
    if (width) setUnit(bounds.width / width);
  }, [bounds.width, view]);

  function sourcePoint(clientX: number, clientY: number) {
    if (view) return view.toSource(clientX, clientY);
    const rect = area.current?.getBoundingClientRect();
    return rect?.width && rect.height ? { x: bounds.x + (clientX - rect.left) * bounds.width / rect.width, y: bounds.y + (clientY - rect.top) * bounds.height / rect.height } : null;
  }

  function commitUpdate({ changes, selection }: Update) {
    if (!changes.length) { setSelection(selection); return; }
    try {
      const file = renderReshape(document, scope, changes, surface.rotationCenter, appearance.bitmapResolution);
      setSelection(selection);
      void commit(file, surface, (member) => { echo.current = { member, selection }; });
    } catch (error) {
      report(error);
    }
  }

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (blocked || gesture.current || event.defaultPrevented || event.button !== 0 || !event.isPrimary) return;
    const point = sourcePoint(event.clientX, event.clientY);
    if (!point) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    let hit = findHit(shapes, selection, new scope.Point(point), (event.pointerType === "touch" ? 14 : 6) * unit);
    let active = selection;
    const client = { x: event.clientX, y: event.clientY };
    const prior = click.current;
    const double = Boolean(hit && prior?.shape === hit.shape && distance(prior.point, client) <= 6 && event.timeStamp - prior.time < 250
      && (hit.type === "node" ? prior.node === nodeKey(hit.node) : !prior.node && (hit.type === "body" || hit.type === "edge")));
    if (double && hit?.type === "edge") hit = { type: "body", shape: hit.shape };
    if (hit?.type === "node") {
      if (!selection.get(hit.shape)?.has(nodeKey(hit.node))) active = selectPoint(selection, hit.shape, hit.node, event.shiftKey);
    } else if (hit?.type === "handle") active = selectPoint(selection, hit.shape, hit.node, event.shiftKey);
    else if (hit?.type === "body" && !selection.has(hit.shape)) active = new Map([...(event.shiftKey ? selection : empty), [hit.shape, noNodes]]);
    gesture.current = { id: event.pointerId, start: point, current: point, client, hit, before: selection,
      selected: active, moved: false, duplicate: event.altKey, separate: false, double, modifiers: event };
    setHover(null);
    setPreview({ changes: [], selection: hit?.type === "body" || hit?.type === "node" || hit?.type === "handle" ? active : event.shiftKey ? selection : empty });
  }

  function track(event: PointerEvent<HTMLDivElement>, done: boolean) {
    if (blocked) return;
    const point = sourcePoint(event.clientX, event.clientY);
    if (!point) { if (done) cancel(); return; }
    const drag = gesture.current;
    if (!drag) {
      if (!done && event.pointerType !== "touch") {
        const hit = findHit(shapes, selection, new scope.Point(point), 6 * unit);
        setHover((previous) => previous?.shape === hit?.shape && previous?.type === hit?.type ? previous : hit);
      }
      return;
    }
    if (event.pointerId !== drag.id) return;
    drag.current = point;
    drag.moved ||= distance(drag.client, { x: event.clientX, y: event.clientY }) >= 2;
    drag.separate ||= drag.moved && event.altKey && drag.hit?.type === "handle";
    drag.modifiers = event;
    const update = updateDrag(scope, shapes, drag);
    if (done) {
      const { hit } = drag;
      click.current = !drag.double && !drag.moved && (hit?.type === "node" || hit?.type === "body")
        ? { time: event.timeStamp, shape: hit.shape, node: hit.type === "node" ? nodeKey(hit.node) : undefined, point: drag.client } : undefined;
      cancel();
      commitUpdate(update);
    } else {
      if (!drag.hit && drag.moved) setMarquee(boxBetween(drag.start, point));
      setPreview(update);
    }
  }

  function selectAll() {
    setSelection(new Map(shapes.map((shape, i) => [i, allNodes(shape)])));
  }

  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (blocked) return;
    const active = gesture.current;
    const changedModifier = event.key === "Shift" || event.key === "Alt";
    if (active && changedModifier) {
      active.modifiers = event;
      active.separate ||= active.moved && event.altKey && active.hit?.type === "handle";
      if (active.moved) setPreview(updateDrag(scope, shapes, active));
      return;
    }
    if (event.type !== "keydown") return;
    if (event.key === "Escape" && (active || selection.size)) {
      if (active) cancel();
      else setSelection(empty);
    } else if (active) return;
    else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") selectAll();
    else if (event.ctrlKey || event.metaKey || event.altKey) return;
    else if (selection.size && (event.key === "Delete" || event.key === "Backspace")) commitUpdate({ changes: editSelected(shapes, selection, "delete"), selection: empty });
    else if (selection.size && arrow[event.key]) {
      const [x, y] = arrow[event.key];
      commitUpdate({ changes: editSelected(shapes, selection, "move", { x: x * unit, y: y * unit }), selection });
    } else if ((event.key === "[" || event.key === "]" || event.code === "BracketLeft" || event.code === "BracketRight") && shapes.length) {
      const candidates = Array.from(selection.size ? selection.keys() : shapes.keys()).flatMap((shape) => pathContours(shapes[shape].geometry)
        .flatMap((path, contour) => path.segments.map((_, index) => ({ shape, node: { contour, index } }))));
      const direction = event.key === "[" || event.code === "BracketLeft" ? -1 : 1;
      let current = candidates.length - 1;
      while (current >= 0 && !selection.get(candidates[current].shape)?.has(nodeKey(candidates[current].node))) --current;
      const next = candidates[((current < 0 && direction < 0 ? 0 : current) + direction + candidates.length) % candidates.length];
      if (next) setSelection(selectPoint(selection, next.shape, next.node, event.shiftKey));
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  const controls = <div className="sb-vector-tools sb-reshape-tools" role="group" aria-label="Path nodes">
    {([["corner", "Pointed", CornerDownRight], ["curve", "Curved", Spline], ["delete", "Delete nodes", Trash2]] as const).map(([operation, name, Icon]) => (
      <button key={operation} type="button" className="sb-art__button" aria-label={name} title={name} disabled={blocked || !picked} onClick={() => {
        area.current?.focus({ preventScroll: true });
        commitUpdate({ changes: editSelected(shapes, selection, operation), selection: operation === "delete" ? empty : selection });
      }}><Icon size={16} aria-hidden /></button>
    ))}
    <button type="button" className="sb-art__button" aria-label="Select all nodes" title="Select all nodes (Ctrl/⌘+A)" disabled={blocked || !shapes.length} onClick={() => { area.current?.focus({ preventScroll: true }); selectAll(); }}><Scan size={16} aria-hidden /></button>
    <span role="status" className="sb-reshape-count">{picked ? `${picked} ${picked === 1 ? "node" : "nodes"} selected` : "Select path nodes"}</span>
  </div>;
  const cursor = hover?.type === "handle" || hover?.type === "node" || hover?.type === "body" ? "grab" : hover?.type === "edge" ? "copy" : "crosshair";
  return <>
    {view?.toolbarHost ? createPortal(controls, view.toolbarHost) : !view ? controls : null}
    <span id={help} hidden>Select a path, then click a node or click an edge to add one. Shift-click, drag a box or double-click the path interior to select multiple nodes. Shift constrains movement. Alt separates handles or duplicates a path dragged from its interior. Use brackets to select nodes, arrows to nudge, Delete to remove and Escape to cancel.</span>
    <img src={previewImage ?? image} alt={appearance.name} draggable={false} className="sb-vector-image" />
    <div ref={area} className={`sb-vector-surface${blocked ? " sb-vector-surface--blocked" : " sb-reshape-surface"}`}
      style={{ left: `${bounds.x * 100 / sourceSize.width}%`, top: `${bounds.y * 100 / sourceSize.height}%`, width: `${bounds.width * 100 / sourceSize.width}%`, height: `${bounds.height * 100 / sourceSize.height}%`, cursor: blocked ? undefined : gesture.current?.moved ? "grabbing" : cursor }}
      role="region" tabIndex={0} aria-label="Reshape vector paths" aria-describedby={help} aria-disabled={blocked}
      onPointerDown={begin} onPointerMove={(event) => track(event, false)} onPointerUp={(event) => track(event, true)}
      onPointerLeave={() => setHover(null)} onPointerCancel={cancel} onLostPointerCapture={cancel} onBlur={cancel} onKeyDown={keys} onKeyUp={keys}>
      {!blocked && (selected.size > 0 || hover || marquee) ? <svg className="sb-reshape-overlay" aria-hidden viewBox={`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`} preserveAspectRatio="none">
        {hover && !selected.has(hover.shape) ? <path className="sb-reshape-outline sb-reshape-hover" d={reshapePathData(pathContours(shapes[hover.shape].projected))} /> : null}
        {Array.from(selected, ([index, nodes]) => {
          const shape = shapes[index];
          const draft = preview?.changes.find((change) => change.shape === shape);
          const geometry = draft?.geometry ?? shape.geometry;
          const { a, b, c, d, e, f } = shape.toSource;
          const shift = draft?.translation ?? { x: 0, y: 0 };
          const position = (point: VectorPoint) => ({ x: a * point.x + c * point.y + e + shift.x, y: b * point.x + d * point.y + f + shift.y });
          const parts = pathContours(geometry);
          const controls = showHandles(parts, nodes);
          return <g key={index}>
            <path className="sb-reshape-outline" d={reshapePathData(parts, shape.arcs)} transform={`matrix(${a} ${b} ${c} ${d} ${e + shift.x} ${f + shift.y})`} />
            {parts.flatMap((path, contour) => path.segments.map((seg, index) => {
              const point = position(seg.point);
              const picked = nodes.has(nodeKey({ contour, index }));
              return <g key={nodeKey({ contour, index })} className={picked ? "sb-reshape-node--picked" : undefined}>
                {picked && controls ? [seg.handleIn, seg.handleOut].map((handle, i) => {
                  if (handle.isZero()) return null;
                  const tip = position(seg.point.add(handle)), r = 3.5 * unit;
                  return <g key={i}>
                    <line className="sb-reshape-tangent" x1={point.x} y1={point.y} x2={tip.x} y2={tip.y} />
                    <rect className="sb-reshape-handle" x={tip.x - r} y={tip.y - r} width={r * 2} height={r * 2} transform={`rotate(45 ${tip.x} ${tip.y})`} />
                  </g>;
                }) : null}
                <circle className="sb-reshape-node" cx={point.x} cy={point.y} r={(picked ? 4.5 : 3.5) * unit} />
              </g>;
            }))}
          </g>;
        })}
        {marquee ? <rect className="sb-reshape-marquee" {...marquee} /> : null}
      </svg> : null}
    </div>
  </>;
}
