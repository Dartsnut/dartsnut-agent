import { CornerDownRight, Scan, Spline, Trash2 } from "lucide-react";
import type paper from "paper";
import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import type { ArtworkSurface } from "./ArtworkViewport";
import type { VectorPoint } from "./vectorGeometry";
import { pathContours, renderReshape, reshapePathData, reshapeScene } from "./vectorReshape";
import { allNodes, arrow, boxBetween, distance, editSelected, empty, findHit, nodeKey, noNodes, selectPoint, showHandles, updateDrag,
  type Bounds, type Drag, type Hit, type Selection, type Update } from "./reshapeGestures";
import type { VectorDocument, VectorFile } from "./vectorSvg";
import "./vectorReshape.css";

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
    const update = updateDrag(scope, shapes, drag, appearance.bitmapResolution);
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
      if (active.moved) setPreview(updateDrag(scope, shapes, active, appearance.bitmapResolution));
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
      const step = appearance.bitmapResolution;
      commitUpdate({ changes: editSelected(shapes, selection, "move", { x: x * step, y: y * step }), selection });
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
