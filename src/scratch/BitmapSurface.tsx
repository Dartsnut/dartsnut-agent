import { Brush, Circle, Eraser, PaintBucket, Slash, Square, SquareDashed, Type } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import type { ScratchArtwork } from "./artwork";
import { ArtworkConversion } from "./ArtworkConversion";
import type { ArtworkSurface } from "./ArtworkViewport";
import { BitmapSelectionControls, BitmapSelectionOverlay, useBitmapSelection } from "./BitmapSelection";
import { PaintColourControl } from "./PaintColourControl";
import { PaintTextControls, usePaintText, type PaintTextAccept } from "./PaintTextControls";
import { rasterBitmapText } from "./bitmapText";
import { usePaintEyedropper } from "./paintEyedropper";
import { cssInk, inkVisible, solidInk, splitInk, type PaintInk } from "./paintInk";
import {
  bitmapChanged, brushBounds, copyBitmap, createBitmapFrame, decodeBitmap, drawShape, drawStroke, fillBitmap, lineEnd, paintBitmapMask, readBitmapPixel, replaceBitmap,
  shapeBounds, unionBounds, type BitmapBounds, type BitmapFrame, type BitmapPoint,
} from "./bitmapPaint";
import "./bitmapPaint.css";

const tools = [
  { id: "select", label: "Select pixels", icon: SquareDashed },
  { id: "brush", label: "Brush", icon: Brush },
  { id: "eraser", label: "Eraser", icon: Eraser },
  { id: "line", label: "Line", icon: Slash },
  { id: "rectangle", label: "Rectangle", icon: Square },
  { id: "ellipse", label: "Ellipse", icon: Circle },
  { id: "fill", label: "Fill", icon: PaintBucket },
  { id: "text", label: "Text", icon: Type },
] as const;

type BitmapTool = typeof tools[number]["id"];
type BitmapSettings = { tool: BitmapTool; size: number; eraserSize: number; colour: string; ink?: PaintInk; filled: boolean; replace: boolean };
const defaults: BitmapSettings = { tool: "brush", size: 1, eraserSize: 1, colour: "#7641d7", filled: true, replace: false };
// The viewport can unmount while a committed PNG decodes; the artwork service lives for the workspace.
const lastSettings = new WeakMap<ScratchArtwork, BitmapSettings>();

type Drag = {
  id: number;
  tool: BitmapSettings;
  base: BitmapFrame;
  frame?: BitmapFrame;
  mask?: BitmapFrame;
  pigment?: BitmapFrame;
  area?: BitmapBounds;
  filledPixels?: Uint8Array;
  start: BitmapPoint;
  last: BitmapPoint;
  surface: ArtworkSurface;
};
type Modifiers = { shiftKey: boolean; altKey: boolean };

export function BitmapSurface({ surface, artwork, disabled = false }: { surface: ArtworkSurface; artwork: ScratchArtwork; disabled?: boolean }) {
  const [settings, setSettings] = useState(() => lastSettings.get(artwork) ?? defaults);
  const text = usePaintText<BitmapPoint>(surface.appearance, settings.tool === "text");
  const [decoded, setDecoded] = useState<{ url: string; frame: BitmapFrame }>();
  const [preview, setPreview] = useState<BitmapFrame>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const drag = useRef<Drag>();
  const eyedropper = usePaintEyedropper();
  const anchor = useRef<HTMLDivElement>(null);
  const display = useRef<HTMLDivElement>(null);
  const hit = useRef<HTMLDivElement>(null);
  const floatingDisplay = useRef<HTMLDivElement>(null);
  const { width, height } = surface.sourceSize;
  const view = surface.view;
  const work = view?.workBounds ?? { x: 0, y: 0, width, height };
  const [handleUnit, setHandleUnit] = useState(1);
  const base = decoded?.url === surface.imageUrl ? decoded.frame : undefined;
  const frozen = disabled || busy || surface.reading === true || !base;
  const selecting = settings.tool === "select";
  const report = (failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure));
  const selection = useBitmapSelection(artwork, base, surface.appearance.memberName, surface.appearance.bitmapResolution,
    (frame, onReplaced) => void commit(frame, surface, onReplaced), report);
  const floating = selection.floating;
  const active = floating?.underlay ?? preview ?? base;
  const shape = settings.tool === "rectangle" || settings.tool === "ellipse";
  const eraser = settings.tool === "eraser";
  const size = eraser ? settings.eraserSize : settings.size;
  const sizing = eraser || settings.tool === "brush" || settings.tool === "line" || (shape && !settings.filled);
  const gradientTool = shape || settings.tool === "fill";

  function update(patch: Partial<BitmapSettings>) {
    eyedropper.cancel();
    if (patch.tool && patch.tool !== settings.tool) selection.command("clear");
    const next = { ...settings, ...patch };
    lastSettings.set(artwork, next);
    setSettings(next);
    if (!patch.tool && selection.shape && !frozen && (patch.ink !== undefined || patch.size !== undefined || patch.filled !== undefined)) {
      selection.restyle({ ...selection.shape, ink: next.ink ?? next.colour, outline: next.filled ? 0 : next.size });
    }
  }

  useEffect(() => {
    let current = true;
    setPreview(undefined);
    eyedropper.cancel();
    decodeBitmap(surface).then((frame) => {
      if (current) setDecoded({ url: surface.imageUrl, frame });
    }, (failure: unknown) => {
      if (current) report(failure);
    });
    return () => { current = false; };
  }, [surface.imageUrl]);

  useLayoutEffect(() => {
    if (active) display.current?.replaceChildren(active.canvas);
  }, [active]);

  useLayoutEffect(() => {
    if (floating) floatingDisplay.current?.replaceChildren(floating.patch.canvas);
  }, [floating]);

  useLayoutEffect(() => {
    const layer = hit.current;
    if (!selecting || !layer) return;
    const screenWidth = layer.getBoundingClientRect().width;
    if (screenWidth) setHandleUnit(parseFloat(getComputedStyle(layer).width) / screenWidth);
  }, [selecting, work.width]);

  // A costume/backdrop chooser keeps focus in the rail; paste still belongs to the displayed bitmap.
  useEffect(() => {
    if (frozen || !selection.canPaste) return;
    const pane = anchor.current?.closest<HTMLElement>(".sb-art");
    if (!pane) return;
    function pasteFromRail(event: globalThis.KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.shiftKey || event.altKey || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "v") return;
      if (!(event.target instanceof HTMLElement) || !event.target.matches("button[role='option'][aria-selected='true']")) return;
      if (selection.command("paste")) {
        event.preventDefault();
        update({ tool: "select" });
        hit.current?.focus({ preventScroll: true });
      }
    }
    pane.addEventListener("keydown", pasteFromRail);
    return () => pane.removeEventListener("keydown", pasteFromRail);
  });

  async function commit(frame: BitmapFrame | (() => Promise<BitmapFrame | null>), target: ArtworkSurface, onReplaced?: (memberName: string) => void) {
    setBusy(true);
    setError(undefined);
    if (typeof frame !== "function") setPreview(frame);
    try {
      if (await replaceBitmap(artwork, target, frame, onReplaced)) return true;
    } catch (failure) { report(failure); }
    finally { setBusy(false); }
    setPreview(undefined);
    return false;
  }

  const acceptText: PaintTextAccept<BitmapPoint> = (draft, _style, layout) => {
    if (!base || frozen || surface.reading) return false;
    return commit(async () => {
      const outline = await layout();
      return outline ? rasterBitmapText(base, draft.at, outline, settings.colour) : null;
    }, surface);
  };

  function project(event: PointerEvent): BitmapPoint | null {
    const box = view ? null : anchor.current?.getBoundingClientRect();
    const point = view?.toSource(event.clientX, event.clientY) ?? (box?.width && box.height ? {
      x: (event.clientX - box.left) * width / box.width,
      y: (event.clientY - box.top) * height / box.height,
    } : null);
    if (!point || work.width <= 0 || work.height <= 0) return null;
    if (selecting || selection.drag.current) return {
      x: Math.max(work.x, Math.min(work.x + work.width, point.x)),
      y: Math.max(work.y, Math.min(work.y + work.height, point.y)),
    };
    return {
      x: Math.max(Math.floor(work.x), Math.min(Math.ceil(work.x + work.width) - 1, Math.floor(point.x))),
      y: Math.max(Math.floor(work.y), Math.min(Math.ceil(work.y + work.height) - 1, Math.floor(point.y))),
    };
  }

  function cancel() {
    const id = selection.cancel() ?? drag.current?.id;
    if (id === undefined) return;
    drag.current = undefined;
    setPreview(undefined);
    if (hit.current?.hasPointerCapture(id)) hit.current.releasePointerCapture(id);
  }

  function pointerDown(event: PointerEvent, handle?: Parameters<typeof selection.start>[3]) {
    if (frozen || text.applying || !base || drag.current || selection.drag.current || event.defaultPrevented || event.button !== 0 || !event.isPrimary) return;
    const point = project(event);
    if (!point) return;
    if (eyedropper.pick(event, () => readBitmapPixel(base, point))) { hit.current?.focus({ preventScroll: true }); return; }
    event.preventDefault();
    event.stopPropagation();
    if (settings.tool === "text") {
      if (surface.reading) return;
      if (!text.draft) text.open(point);
      else void text.apply(acceptText).then((applied) => { if (applied) hit.current?.focus({ preventScroll: true }); });
      return;
    }
    hit.current?.focus({ preventScroll: true });
    hit.current?.setPointerCapture(event.pointerId);
    setError(undefined);
    const box = selection.box;
    const insideShape = selection.shape && box && point.x >= box.x && point.x < box.x + box.width
      && point.y >= box.y && point.y < box.y + box.height;
    if (selecting || handle || insideShape) selection.start(event.pointerId, point, event, handle);
    else {
      if (selection.hasSelection) selection.command("clear");
      const gesture = { id: event.pointerId, tool: settings, base, start: point, last: point, surface };
      drag.current = gesture;
      draw(gesture, point, event);
    }
  }

  function updateSelection(id: number, point: BitmapPoint, modifiers: Modifiers) {
    try { selection.update(id, point, modifiers); }
    catch (failure) { cancel(); report(failure); }
  }

  useLayoutEffect(() => {
    if (disabled) { cancel(); eyedropper.cancel(); }
  }, [disabled]);

  function draw(gesture: Drag, point: BitmapPoint, modifiers: Modifiers) {
    const { tool: { tool, colour, ink: palette, size, eraserSize, filled, replace }, base, start, frame, last } = gesture;
    const ink = (tool === "line" || tool === "brush" ? colour : palette) ?? colour;
    if (tool !== "fill" && tool !== "eraser" && !inkVisible(ink)) return;
    const wet = splitInk(colour).alpha < 1;
    if (tool === "brush" || tool === "eraser") {
      if (frame && point.x === last.x && point.y === last.y) return;
      const diameter = tool === "eraser" ? eraserSize : size;
      const area = brushBounds(last, point, diameter);
      gesture.area = gesture.area ? unionBounds(gesture.area, area) : area;
      if (tool !== "eraser" && wet) {
        const mask = gesture.mask;
        const bounds = gesture.area;
        gesture.mask = !mask ? createBitmapFrame(bounds)
          : bounds.x === mask.bounds.x && bounds.y === mask.bounds.y && bounds.width === mask.bounds.width && bounds.height === mask.bounds.height
            ? mask : copyBitmap(mask, bounds);
        drawStroke(gesture.mask, last, point, diameter, "#000");
        gesture.frame = copyBitmap(base, unionBounds(base.bounds, gesture.mask.bounds), frame);
        gesture.pigment = paintBitmapMask(gesture.frame, gesture.mask, ink, gesture.pigment);
      } else {
        const source = frame ?? base;
        const bounds = tool === "eraser" ? base.bounds : unionBounds(source.bounds, area);
        gesture.frame = frame && bounds.x === frame.bounds.x && bounds.y === frame.bounds.y && bounds.width === frame.bounds.width && bounds.height === frame.bounds.height
          ? frame : copyBitmap(source, bounds);
        drawStroke(gesture.frame, last, point, diameter, colour, tool === "eraser");
      }
    } else if (tool === "fill") {
      gesture.frame ??= copyBitmap(base, base.bounds);
      gesture.filledPixels ??= new Uint8Array(base.bounds.width * base.bounds.height);
      if (fillBitmap(gesture.frame, point, ink, replace || modifiers.shiftKey, gesture.filledPixels)) gesture.area = base.bounds;
    } else if (tool === "line") {
      const end = lineEnd(start, point, modifiers.shiftKey);
      gesture.area = brushBounds(start, end, size);
      gesture.frame = copyBitmap(base, unionBounds(base.bounds, gesture.area), frame);
      if (wet) {
        const mask = createBitmapFrame(gesture.area);
        drawStroke(mask, start, end, size, "#000");
        paintBitmapMask(gesture.frame, mask, ink);
      } else drawStroke(gesture.frame, start, end, size, colour);
    } else if (tool === "rectangle" || tool === "ellipse") {
      gesture.area = shapeBounds(start, point, modifiers.shiftKey, modifiers.altKey);
      gesture.frame = copyBitmap(base, unionBounds(base.bounds, gesture.area), frame);
      drawShape(gesture.frame, tool, gesture.area, ink, filled ? 0 : size);
    }
    gesture.last = point;
    setPreview(gesture.frame);
  }

  const cssBounds = (box: BitmapBounds) => ({
    left: `${box.x / width * 100}%`, top: `${box.y / height * 100}%`,
    width: `${box.width / width * 100}%`, height: `${box.height / height * 100}%`,
  });

  const hitBounds = (box: BitmapBounds) => ({
    left: `${(box.x - work.x) / work.width * 100}%`, top: `${(box.y - work.y) / work.height * 100}%`,
    width: `${box.width / work.width * 100}%`, height: `${box.height / work.height * 100}%`,
  });

  const toolbar = (
    <div className="sb-bitmap__toolbar" role="group" aria-label="Bitmap tools">
      {tools.map(({ id, label, icon: Icon }) => (
        <button key={id} type="button" className="sb-art__button" disabled={disabled || busy || text.applying} aria-label={label} title={label}
          aria-pressed={settings.tool === id} onClick={async () => {
            if (id !== settings.tool && text.draft && !await text.apply(acceptText)) return;
            update({ tool: id });
            if (id === "select") hit.current?.focus({ preventScroll: true });
          }}>
          <Icon size={16} aria-hidden />
        </button>
      ))}
      {selecting && <BitmapSelectionControls disabled={frozen} selected={selection.hasSelection} canPaste={selection.canPaste}
        run={(command) => { if (selection.command(command)) hit.current?.focus({ preventScroll: true }); }} />}
      {!eraser && !selecting && <PaintColourControl label="Paint" gradients={gradientTool} ink={(gradientTool ? settings.ink : undefined) ?? settings.colour} disabled={frozen || text.applying}
        onChange={(ink) => update({ ink, colour: solidInk(ink) })} onSample={eyedropper.arm} />}
      {eyedropper.active && <span className="sb-ink__sampling" role="status">Pick a colour on the artwork · Esc to cancel</span>}
      {sizing && <label>{eraser ? "Eraser size" : "Size"} <input key={eraser ? "eraser" : "stroke"} type="number" min={1} max={100} step={1}
        defaultValue={size} disabled={disabled || busy} onChange={(event) => {
          const input = event.currentTarget;
          if (input.validity.valid && input.value) update(eraser ? { eraserSize: input.valueAsNumber } : { size: input.valueAsNumber });
        }} onBlur={(event) => { event.currentTarget.valueAsNumber = size; }} /> px</label>}
      {shape && <label>Shape style <select aria-label="Shape style" value={settings.filled ? "filled" : "outline"} disabled={disabled || busy}
        onChange={(event) => update({ filled: event.currentTarget.value === "filled" })}>
        <option value="filled">Filled</option><option value="outline">Outline</option>
      </select></label>}
      {settings.tool === "fill" && <label><input type="checkbox" checked={settings.replace} disabled={disabled || busy}
        onChange={(event) => update({ replace: event.currentTarget.checked })} /> Replace matching colours</label>}
      {settings.tool === "text" && <PaintTextControls text={text} disabled={frozen || text.applying}
        focusCanvas={() => hit.current?.focus({ preventScroll: true })} accept={acceptText} />}
      <ArtworkConversion key={surface.appearance.memberName} surface={surface} artwork={artwork} disabled={frozen || !!text.draft} />
      {error && <span className="sb-targets__error" role="alert">{error}</span>}
    </div>
  );

  return (
    <div ref={anchor} className="sb-bitmap">
      {view?.toolbarHost && createPortal(toolbar, view.toolbarHost)}
      {!base && <img src={surface.imageUrl} alt={surface.appearance.name} draggable={false} />}
      {active && <div ref={display} className="sb-bitmap__pixels" style={cssBounds(active.bounds)} aria-hidden="true" />}
      {floating && <div ref={floatingDisplay} className="sb-bitmap__pixels" style={cssBounds(floating.patch.bounds)} aria-hidden="true" />}
      <div ref={hit} className="sb-bitmap__hit" style={{ ...cssBounds(work), "--bitmap-ui-px": `${handleUnit}px` } as CSSProperties} tabIndex={frozen ? -1 : 0} role="region" aria-label="Bitmap canvas"
        aria-busy={busy} aria-disabled={frozen} data-sampling={eyedropper.active || undefined} title={selecting ? "Drag to select pixels. Arrow keys move the selection." : settings.tool === "fill" ? "Shift: replace matching colours" : shape ? "Shift: equal sides. Alt: draw from centre." : settings.tool === "line" ? "Shift: snap line angle" : undefined}
        data-paint-area=""
        onPointerDown={(event) => pointerDown(event)}
        onPointerMove={(event) => {
          const gesture = drag.current;
          const selectingDrag = selection.drag.current?.id === event.pointerId;
          if (!selectingDrag && gesture?.id !== event.pointerId) return;
          const point = project(event);
          if (!point) return;
          if (selectingDrag) updateSelection(event.pointerId, point, event);
          else if (gesture) draw(gesture, point, event);
        }}
        onPointerUp={(event) => {
          const gesture = drag.current;
          if (selection.drag.current?.id === event.pointerId) selection.end(event.pointerId, project(event), event);
          if (!gesture || gesture.id !== event.pointerId) return;
          const point = project(event);
          if (point && (point.x !== gesture.last.x || point.y !== gesture.last.y)) draw(gesture, point, event);
          drag.current = undefined;
          const { base, frame, area } = gesture;
          if (frame && area && (gesture.tool.tool === "rectangle" || gesture.tool.tool === "ellipse")) {
            const { tool, ink, colour, filled, size } = gesture.tool;
            selection.insertShape(area, { tool, ink: ink ?? colour, outline: filled ? 0 : size });
            setPreview(undefined);
          } else if (frame && area && bitmapChanged(base, frame, area)) void commit(frame, gesture.surface);
          else setPreview(undefined);
        }}
        onPointerCancel={(event) => { if (drag.current?.id === event.pointerId || selection.drag.current?.id === event.pointerId) cancel(); }}
        onLostPointerCapture={(event) => { if (drag.current?.id === event.pointerId || selection.drag.current?.id === event.pointerId) cancel(); }}
        onBlur={cancel}
        onKeyDown={(event) => {
          const gesture = drag.current;
          const selectingDrag = selection.drag.current;
          if (!gesture && !selectingDrag) {
            const key = event.key.toLowerCase();
            if (!event.nativeEvent.isComposing && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && (key === "a" || key === "v")) {
              event.preventDefault();
              event.stopPropagation();
              if (!frozen) {
                if (!selecting) update({ tool: "select" });
                selection.command(key === "a" ? "all" : "paste");
              }
            } else if ((selecting || selection.shape) && !frozen) selection.key(event);
            else if (settings.tool === "text" && !frozen && !surface.reading && !text.draft && event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              text.open({ x: Math.floor(surface.rotationCenter.x), y: Math.floor(surface.rotationCenter.y) });
            }
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            cancel();
          } else if (event.key === "Shift" || event.key === "Alt") {
            if (gesture) draw(gesture, gesture.last, event);
            else if (selectingDrag?.last) updateSelection(selectingDrag.id, selectingDrag.last, event);
          }
        }}
        onKeyUp={(event) => {
          if (event.key !== "Shift" && event.key !== "Alt") return;
          const gesture = drag.current;
          const selectingDrag = selection.drag.current;
          if (gesture) draw(gesture, gesture.last, event);
          else if (selectingDrag?.last) updateSelection(selectingDrag.id, selectingDrag.last, event);
        }}
      >
        {text.draft && !eyedropper.active && <svg className="sb-paint-text__preview" aria-hidden="true" viewBox={`${work.x} ${work.y} ${work.width} ${work.height}`} preserveAspectRatio="none">
          <g transform={`translate(${text.draft.at.x} ${text.draft.at.y})`}>
            {text.outline && <path d={text.outline.path} fill={cssInk(settings.colour)} />}
            <rect {...(text.outline?.bounds ?? { x: 0, y: 0, width: 1, height: text.style.size })} />
          </g>
        </svg>}
        {(selecting || selection.shape) && selection.box && <BitmapSelectionOverlay box={selection.box} position={hitBounds}
          showHandles={selection.hasSelection && !selection.drag.current} disabled={frozen} down={pointerDown} keyDown={selection.key} />}
      </div>
    </div>
  );
}
