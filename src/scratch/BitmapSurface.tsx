import { Brush, Circle, Eraser, PaintBucket, Slash, Square } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import type { ScratchArtwork } from "./artwork";
import type { ArtworkSurface } from "./ArtworkViewport";
import {
  bitmapChanged, brushBounds, copyBitmap, decodeBitmap, drawShape, drawStroke, fillBitmap, lineEnd, replaceBitmap,
  shapeBounds, unionBounds, type BitmapBounds, type BitmapFrame, type BitmapPoint,
} from "./bitmapPaint";
import "./bitmapPaint.css";

const tools = [
  { id: "brush", label: "Brush", icon: Brush },
  { id: "eraser", label: "Eraser", icon: Eraser },
  { id: "line", label: "Line", icon: Slash },
  { id: "rectangle", label: "Rectangle", icon: Square },
  { id: "ellipse", label: "Ellipse", icon: Circle },
  { id: "fill", label: "Fill", icon: PaintBucket },
] as const;

type BitmapTool = typeof tools[number]["id"];
type BitmapSettings = { tool: BitmapTool; size: number; eraserSize: number; colour: string; filled: boolean; replace: boolean };
const defaults: BitmapSettings = { tool: "brush", size: 1, eraserSize: 1, colour: "#7641d7", filled: true, replace: false };
// The viewport can unmount while a committed PNG decodes; the artwork service lives for the workspace.
const lastSettings = new WeakMap<ScratchArtwork, BitmapSettings>();

type Drag = {
  id: number;
  tool: BitmapSettings;
  base: BitmapFrame;
  frame?: BitmapFrame;
  area?: BitmapBounds;
  start: BitmapPoint;
  last: BitmapPoint;
  surface: ArtworkSurface;
};
type Modifiers = { shiftKey: boolean; altKey: boolean };

export function BitmapSurface({ surface, artwork, disabled = false }: { surface: ArtworkSurface; artwork: ScratchArtwork; disabled?: boolean }) {
  const [settings, setSettings] = useState(() => lastSettings.get(artwork) ?? defaults);
  const [base, setBase] = useState<BitmapFrame>();
  const [preview, setPreview] = useState<BitmapFrame>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const drag = useRef<Drag>();
  const anchor = useRef<HTMLDivElement>(null);
  const display = useRef<HTMLDivElement>(null);
  const hit = useRef<HTMLDivElement>(null);
  const { width, height } = surface.sourceSize;
  const view = surface.view;
  const work = view?.workBounds ?? { x: 0, y: 0, width, height };
  const active = preview ?? base;
  const frozen = disabled || busy || !base;
  const shape = settings.tool === "rectangle" || settings.tool === "ellipse";
  const eraser = settings.tool === "eraser";
  const size = eraser ? settings.eraserSize : settings.size;
  const sizing = eraser || settings.tool === "brush" || settings.tool === "line" || (shape && !settings.filled);

  function update(patch: Partial<BitmapSettings>) {
    const next = { ...settings, ...patch };
    lastSettings.set(artwork, next);
    setSettings(next);
  }

  useEffect(() => {
    let mounted = true;
    decodeBitmap(surface).then((frame) => {
      if (mounted) setBase(frame);
    }, (failure: unknown) => {
      if (mounted) setError(failure instanceof Error ? failure.message : String(failure));
    });
    return () => { mounted = false; };
    // PaintSurface keys this component to the source revision.
  }, [surface.imageUrl]);

  useLayoutEffect(() => {
    if (active) display.current?.replaceChildren(active.canvas);
  }, [active]);

  function project(event: PointerEvent): BitmapPoint | null {
    const box = view ? null : anchor.current?.getBoundingClientRect();
    const point = view?.toSource(event.clientX, event.clientY) ?? (box?.width && box.height ? {
      x: (event.clientX - box.left) * width / box.width,
      y: (event.clientY - box.top) * height / box.height,
    } : null);
    if (!point || work.width <= 0 || work.height <= 0) return null;
    // Captured drags outside the well still finish at its last visible pixel.
    return {
      x: Math.max(Math.floor(work.x), Math.min(Math.ceil(work.x + work.width) - 1, Math.floor(point.x))),
      y: Math.max(Math.floor(work.y), Math.min(Math.ceil(work.y + work.height) - 1, Math.floor(point.y))),
    };
  }

  function cancel() {
    const gesture = drag.current;
    if (!gesture) return;
    drag.current = undefined;
    setPreview(undefined);
    if (hit.current?.hasPointerCapture(gesture.id)) hit.current.releasePointerCapture(gesture.id);
  }

  useLayoutEffect(() => {
    if (disabled) cancel();
  }, [disabled]);

  function draw(gesture: Drag, point: BitmapPoint, modifiers: Modifiers) {
    const { tool: { tool, colour, size, eraserSize, filled, replace }, base, start, frame, last } = gesture;
    if (tool === "brush" || tool === "eraser") {
      if (frame && point.x === last.x && point.y === last.y) return;
      const diameter = tool === "eraser" ? eraserSize : size;
      const area = brushBounds(last, point, diameter);
      const source = frame ?? base;
      const bounds = tool === "eraser" ? base.bounds : unionBounds(source.bounds, area);
      gesture.frame = frame && bounds.x === frame.bounds.x && bounds.y === frame.bounds.y && bounds.width === frame.bounds.width && bounds.height === frame.bounds.height
        ? frame : copyBitmap(source, bounds);
      drawStroke(gesture.frame, last, point, diameter, colour, tool === "eraser");
      gesture.area = gesture.area ? unionBounds(gesture.area, area) : area;
    } else if (tool === "fill") {
      gesture.frame = copyBitmap(base, base.bounds, frame);
      gesture.area = fillBitmap(gesture.frame, start, colour, replace || modifiers.shiftKey) ? base.bounds : undefined;
    } else if (tool === "line") {
      const end = lineEnd(start, point, modifiers.shiftKey);
      gesture.area = brushBounds(start, end, size);
      gesture.frame = copyBitmap(base, unionBounds(base.bounds, gesture.area), frame);
      drawStroke(gesture.frame, start, end, size, colour);
    } else {
      gesture.area = shapeBounds(start, point, modifiers.shiftKey, modifiers.altKey);
      gesture.frame = copyBitmap(base, unionBounds(base.bounds, gesture.area), frame);
      drawShape(gesture.frame, tool, gesture.area, colour, filled ? 0 : size);
    }
    gesture.last = point;
    setPreview(gesture.frame);
  }

  const cssBounds = (box: BitmapBounds) => ({
    left: `${box.x / width * 100}%`, top: `${box.y / height * 100}%`,
    width: `${box.width / width * 100}%`, height: `${box.height / height * 100}%`,
  });

  const toolbar = (
    <div className="sb-bitmap__toolbar" role="group" aria-label="Bitmap tools">
      {tools.map(({ id, label, icon: Icon }) => (
        <button key={id} type="button" className="sb-art__button" disabled={disabled || busy} aria-label={label} title={label}
          aria-pressed={settings.tool === id} onClick={() => update({ tool: id })}>
          <Icon size={16} aria-hidden />
        </button>
      ))}
      {!eraser && <label>Colour <input type="color" value={settings.colour} disabled={disabled || busy} onChange={(event) => update({ colour: event.currentTarget.value })} /></label>}
      {sizing && <label>{eraser ? "Eraser size" : "Size"} <input key={eraser ? "eraser" : "stroke"} type="number" min={1} max={100} step={1}
        defaultValue={size} disabled={disabled || busy} onChange={(event) => {
          const input = event.currentTarget;
          if (input.validity.valid && input.value) update(eraser ? { eraserSize: input.valueAsNumber } : { size: input.valueAsNumber });
        }} onBlur={(event) => { event.currentTarget.valueAsNumber = size; }} /> px</label>}
      {shape && <label>Shape style <select value={settings.filled ? "filled" : "outline"} disabled={disabled || busy}
        onChange={(event) => update({ filled: event.currentTarget.value === "filled" })}>
        <option value="filled">Filled</option><option value="outline">Outline</option>
      </select></label>}
      {settings.tool === "fill" && <label><input type="checkbox" checked={settings.replace} disabled={disabled || busy}
        onChange={(event) => update({ replace: event.currentTarget.checked })} /> Replace matching colours</label>}
      {error && <span className="sb-targets__error" role="alert">{error}</span>}
    </div>
  );

  return (
    <div ref={anchor} className="sb-bitmap">
      {view?.toolbarHost && createPortal(toolbar, view.toolbarHost)}
      {!base && <img src={surface.imageUrl} alt={surface.appearance.name} draggable={false} />}
      {active && <div ref={display} className="sb-bitmap__pixels" style={cssBounds(active.bounds)} aria-hidden="true" />}
      <div ref={hit} className="sb-bitmap__hit" style={cssBounds(work)} tabIndex={frozen ? -1 : 0} role="region" aria-label="Bitmap canvas"
        aria-busy={busy} aria-disabled={frozen} title={settings.tool === "fill" ? "Shift: replace matching colours" : shape ? "Shift: equal sides. Alt: draw from centre." : settings.tool === "line" ? "Shift: snap line angle" : undefined}
        onPointerDown={(event) => {
          if (frozen || !base || drag.current || event.defaultPrevented || event.button !== 0 || !event.isPrimary) return;
          const point = project(event);
          if (!point) return;
          event.currentTarget.focus({ preventScroll: true });
          event.currentTarget.setPointerCapture(event.pointerId);
          setError(undefined);
          const gesture = { id: event.pointerId, tool: settings, base, start: point, last: point, surface };
          drag.current = gesture;
          draw(gesture, point, event);
        }}
        onPointerMove={(event) => {
          const gesture = drag.current;
          if (!gesture || gesture.id !== event.pointerId || gesture.tool.tool === "fill") return;
          const point = project(event);
          if (point) draw(gesture, point, event);
        }}
        onPointerUp={async (event) => {
          const gesture = drag.current;
          if (!gesture || gesture.id !== event.pointerId) return;
          const point = project(event);
          if (point && gesture.tool.tool !== "fill" && (point.x !== gesture.last.x || point.y !== gesture.last.y)) draw(gesture, point, event);
          drag.current = undefined;
          const { base, frame, area } = gesture;
          try {
            if (frame && area && (gesture.tool.tool === "fill" || bitmapChanged(base, frame, area))) {
              setBusy(true);
              if (await replaceBitmap(artwork, gesture.surface, frame)) return;
            }
          } catch (failure) {
            setError(failure instanceof Error ? failure.message : String(failure));
          }
          setBusy(false);
          setPreview(undefined);
        }}
        onPointerCancel={(event) => { if (drag.current?.id === event.pointerId) cancel(); }}
        onLostPointerCapture={(event) => { if (drag.current?.id === event.pointerId) cancel(); }}
        onBlur={cancel}
        onKeyDown={(event) => {
          const gesture = drag.current;
          if (!gesture) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            cancel();
          } else if (event.key === "Shift" || event.key === "Alt") draw(gesture, gesture.last, event);
        }}
        onKeyUp={(event) => {
          const gesture = drag.current;
          if (gesture && (event.key === "Shift" || event.key === "Alt")) draw(gesture, gesture.last, event);
        }}
      />
    </div>
  );
}
