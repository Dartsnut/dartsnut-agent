import { ClipboardPaste, Copy, CopyPlus, FlipHorizontal2, FlipVertical2, RotateCcw, RotateCw, Scan, Scissors, Trash2, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import type { ScratchArtwork } from "./artwork";
import { bitmapChanged, copyBitmap, createBitmapFrame, drawShape, unionBounds, type BitmapBounds, type BitmapFrame, type BitmapPoint } from "./bitmapPaint";
import { bitmapResize, marqueeBounds, offsetBitmap, resizeBitmap, rotateBitmap, scaleBitmap, type BitmapHandle } from "./bitmapSelectionPixels";
import { paintClipboard, rasterizeClipboard } from "./paintClipboard";
import type { PaintInk } from "./paintInk";
import "./bitmapSelection.css";

type Shape = { tool: "rectangle" | "ellipse"; ink: PaintInk; outline: number };
type Selection = { patch: BitmapFrame; underlay?: BitmapFrame; shape?: Shape };
type Floating = Selection & { underlay: BitmapFrame };
type Preview = { box?: BitmapBounds; floating?: Floating };
type Handle = BitmapHandle | "rotate";
type Modifiers = { shiftKey: boolean; altKey: boolean };
type Transform = "move" | Handle;
type Position = (bounds: BitmapBounds) => CSSProperties;
type Gesture = {
  id: number;
  start: BitmapPoint;
  last?: BitmapPoint;
  shifted?: boolean;
  alt?: boolean;
  transform?: Transform;
  original?: Selection;
  underlay?: BitmapFrame;
  preview?: Preview;
  duplicate: boolean;
};

const commands = [
  { id: "all", label: "Select all pixels", shortcut: "Ctrl/⌘+A", icon: Scan },
  { id: "clear", label: "Clear pixel selection", shortcut: "Esc", icon: X },
  { id: "cut", label: "Cut pixels", shortcut: "Ctrl/⌘+X", icon: Scissors },
  { id: "copy", label: "Copy pixels", shortcut: "Ctrl/⌘+C", icon: Copy },
  { id: "paste", label: "Paste pixels", shortcut: "Ctrl/⌘+V", icon: ClipboardPaste },
  { id: "duplicate", label: "Duplicate pixels", shortcut: "Ctrl/⌘+D", icon: CopyPlus },
  { id: "delete", label: "Delete pixels", shortcut: "Delete", icon: Trash2 },
  { id: "rotateLeft", label: "Rotate pixels left", icon: RotateCcw },
  { id: "rotateRight", label: "Rotate pixels right", icon: RotateCw },
  { id: "flipX", label: "Flip pixels horizontally", icon: FlipHorizontal2 },
  { id: "flipY", label: "Flip pixels vertically", icon: FlipVertical2 },
] as const;
type Command = typeof commands[number]["id"];

const arrows: Record<string, BitmapPoint> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };
const shortcuts: Record<string, Command> = { a: "all", x: "cut", c: "copy", v: "paste", d: "duplicate" };

function clearPatch(base: BitmapFrame, selected: Selection): BitmapFrame {
  if (selected.underlay) return selected.underlay;
  const frame = copyBitmap(base, base.bounds);
  const { x, y, width, height } = selected.patch.bounds;
  frame.context.clearRect(x - frame.bounds.x, y - frame.bounds.y, width, height);
  return frame;
}

export function useBitmapSelection(artwork: ScratchArtwork, base: BitmapFrame | undefined, revision: string | null, resolution: number, commit: (
  frame: BitmapFrame | (() => Promise<BitmapFrame | null>), onReplaced: (memberName: string) => void
) => void, report: (error: unknown) => void) {
  const [selected, setSelected] = useState<Selection>();
  const [preview, setPreview] = useState<Preview>();
  const [, refreshClipboard] = useState(0);
  const drag = useRef<Gesture>();
  const echo = useRef<{ memberName: string; selected?: Selection }>();

  function cancel() {
    const gesture = drag.current;
    if (!gesture) return;
    drag.current = undefined;
    setPreview(undefined);
    return gesture.id;
  }

  useLayoutEffect(() => {
    const ownRevision = echo.current?.memberName === revision ? echo.current : undefined;
    echo.current = undefined;
    cancel();
    setSelected(ownRevision?.selected);
  }, [revision]);

  function select(bounds: BitmapBounds) {
    if (base) setSelected({ patch: copyBitmap(base, bounds) });
  }

  function apply(underlay: BitmapFrame, patch: BitmapFrame | undefined, from?: BitmapBounds, shape?: Shape) {
    if (!base) return;
    const bounds = patch ? unionBounds(base.bounds, patch.bounds) : base.bounds;
    const result = !patch && underlay.bounds === bounds ? underlay : copyBitmap(underlay, bounds);
    if (patch) result.context.drawImage(patch.canvas, patch.bounds.x - bounds.x, patch.bounds.y - bounds.y);
    if (!(from && bitmapChanged(base, result, from)) && !(patch && bitmapChanged(base, result, patch.bounds))) {
      setSelected(patch ? { underlay, patch, shape } : undefined);
      return;
    }
    commit(result, (memberName) => {
      echo.current = { memberName, selected: patch ? {
        underlay: offsetBitmap(underlay, -bounds.x, -bounds.y),
        patch: offsetBitmap(patch, -bounds.x, -bounds.y),
        shape,
      } : undefined };
    });
  }

  function transform(patch: BitmapFrame, shape?: Shape) {
    if (base && selected && patch !== selected.patch) apply(clearPatch(base, selected), patch, selected.patch.bounds, shape);
  }

  function drawShapePatch(shape: Shape, bounds: BitmapBounds) {
    const patch = createBitmapFrame(bounds);
    drawShape(patch, shape.tool, bounds, shape.ink, shape.outline);
    return patch;
  }

  function insertShape(bounds: BitmapBounds, shape: Shape) {
    if (base) apply(base, drawShapePatch(shape, bounds), undefined, shape);
  }

  function restyle(shape: Shape) {
    if (selected?.shape) transform(drawShapePatch(shape, selected.patch.bounds), shape);
  }

  function paste(source: BitmapFrame | (() => Promise<BitmapFrame>), underlay: BitmapFrame) {
    function centre(copied: BitmapFrame) {
      const { x, y, width, height } = underlay.bounds;
      return offsetBitmap(copied, x + Math.floor((width - copied.bounds.width) / 2) - copied.bounds.x,
        y + Math.floor((height - copied.bounds.height) / 2) - copied.bounds.y);
    }
    if (typeof source !== "function") {
      apply(underlay, centre(source));
      return;
    }
    let next: Selection | undefined;
    commit(async () => {
      const patch = centre(await source());
      const bounds = unionBounds(underlay.bounds, patch.bounds);
      const result = copyBitmap(underlay, bounds);
      result.context.drawImage(patch.canvas, patch.bounds.x - bounds.x, patch.bounds.y - bounds.y);
      next = { underlay: offsetBitmap(underlay, -bounds.x, -bounds.y), patch: offsetBitmap(patch, -bounds.x, -bounds.y) };
      return result;
    }, (memberName) => { echo.current = { memberName, selected: next }; });
  }

  function command(id: Command): boolean {
    if (!base || drag.current) return false;
    try {
      if (id === "all") select(base.bounds);
      else if (id === "paste") {
        const copied = paintClipboard.get(artwork);
        if (!copied) return false;
        // Preserve source pixels for bitmap-to-bitmap paste, rasterize vectors at destination density.
        paste(copied.kind === "bitmap" ? copied.frame : () => rasterizeClipboard(copied.clip, resolution, artwork.read), base);
      } else {
        if (!selected) return false;
        const { patch } = selected;
        if (id === "clear") setSelected(undefined);
        else if (id === "delete" || id === "cut" || id === "copy") {
          if (id !== "delete") { paintClipboard.set(artwork, { kind: "bitmap", frame: patch, resolution }); refreshClipboard((n) => n + 1); }
          if (id !== "copy") apply(clearPatch(base, selected), undefined, patch.bounds);
        } else if (id === "duplicate") apply(base, offsetBitmap(patch, 1, 1));
        else if (id === "flipX" || id === "flipY") transform(scaleBitmap(patch, patch.bounds, id === "flipX", id === "flipY"));
        else transform(rotateBitmap(patch, id === "rotateLeft" ? -Math.PI / 2 : Math.PI / 2));
      }
    } catch (error) { report(error); }
    return true;
  }

  function start(id: number, point: BitmapPoint, event: Modifiers, handle?: Handle) {
    const box = selected?.patch.bounds;
    const inside = box && point.x >= box.x && point.x < box.x + box.width && point.y >= box.y && point.y < box.y + box.height;
    drag.current = { id, start: point, transform: handle ?? (inside ? "move" : undefined), original: selected, duplicate: !handle && Boolean(inside) && event.altKey };
  }

  function update(id: number, point: BitmapPoint, modifiers: Modifiers): Preview | undefined {
    const gesture = drag.current;
    if (!base || !gesture || gesture.id !== id) return;
    const { last, start, original, transform } = gesture;
    const { shiftKey, altKey } = modifiers;
    if (point.x === last?.x && point.y === last.y && shiftKey === gesture.shifted && altKey === gesture.alt) return gesture.preview;
    gesture.last = point;
    gesture.shifted = shiftKey;
    gesture.alt = altKey;
    let next: Preview | undefined;
    if (point.x !== start.x || point.y !== start.y) {
      if (!transform || !original) next = { box: marqueeBounds(start, point, base.bounds) };
      else {
        const { patch } = original;
        const dx = Math.round(point.x - start.x), dy = Math.round(point.y - start.y);
        let moved: BitmapFrame;
        if (transform === "move") {
          moved = offsetBitmap(patch, shiftKey && Math.abs(dx) < Math.abs(dy) ? 0 : dx, shiftKey && Math.abs(dy) <= Math.abs(dx) ? 0 : dy);
        } else if (transform === "rotate") {
          const { x, y, width, height } = patch.bounds;
          const cx = x + width / 2, cy = y + height / 2;
          let angle = Math.atan2(point.y - cy, point.x - cx) - Math.atan2(start.y - cy, start.x - cx);
          if (shiftKey) angle = Math.round(angle / (Math.PI / 4)) * Math.PI / 4;
          moved = rotateBitmap(patch, angle);
        } else moved = original.shape
          ? drawShapePatch(original.shape, bitmapResize(patch.bounds, transform, { x: dx, y: dy }, shiftKey, altKey).bounds)
          : resizeBitmap(patch, transform, { x: dx, y: dy }, shiftKey, altKey);
        if (moved !== patch) {
          gesture.underlay ??= gesture.duplicate ? base : clearPatch(base, original);
          next = { floating: { patch: moved, underlay: gesture.underlay, shape: transform === "rotate" ? undefined : original.shape } };
        }
      }
    }
    gesture.preview = next;
    setPreview(next);
    return next;
  }

  function end(id: number, point: BitmapPoint | null, event: Modifiers) {
    const gesture = drag.current;
    if (!gesture || gesture.id !== id) return;
    try {
      const final = point ? update(id, point, event) : gesture.preview;
      cancel();
      if (final?.floating) apply(final.floating.underlay, final.floating.patch, gesture.duplicate ? undefined : gesture.original?.patch.bounds, final.floating.shape);
      else if (!gesture.transform) {
        if (final?.box) select(final.box);
        else setSelected(undefined);
      }
    } catch (error) { cancel(); report(error); }
  }

  function key(event: KeyboardEvent, handle?: Handle) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || drag.current || !selected && handle) return;
    const modifier = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const action = modifier && !event.altKey && !event.shiftKey ? shortcuts[key]
      : !modifier && (key === "delete" || key === "backspace") ? "delete"
      : !modifier && (key === "escape" || key === "enter") ? "clear" : undefined;
    const arrow = !modifier && arrows[event.key];
    if (action ? !command(action) : !arrow || !selected) return;
    event.preventDefault();
    event.stopPropagation();
    if (!action && arrow && selected) {
      const { patch } = selected;
      const step = event.shiftKey ? 10 : 1;
      try {
        const delta = { x: arrow.x * step, y: arrow.y * step };
        if (handle === "rotate") transform(rotateBitmap(patch, (arrow.x || arrow.y) * Math.PI / (event.shiftKey ? 4 : 12)));
        else if (handle && selected.shape) transform(drawShapePatch(selected.shape, bitmapResize(patch.bounds, handle, delta, event.shiftKey, event.altKey).bounds), selected.shape);
        else if (handle) transform(resizeBitmap(patch, handle, delta, event.shiftKey, event.altKey));
        else transform(offsetBitmap(patch, delta.x, delta.y), selected.shape);
      } catch (error) { report(error); }
    }
  }

  return {
    drag, start, update, end, cancel, command, key,
    hasSelection: Boolean(selected), canPaste: paintClipboard.has(artwork), insertShape, restyle,
    shape: selected?.shape,
    box: preview ? preview.floating?.patch.bounds ?? preview.box : selected?.patch.bounds,
    floating: preview?.floating,
  };
}

export function BitmapSelectionControls({ disabled, selected, canPaste, run }: {
  disabled: boolean; selected: boolean; canPaste: boolean; run: (command: Command) => void;
}) {
  return <div className="sb-bitmap-selection__commands" role="group" aria-label="Pixel selection actions" tabIndex={0}>
    {commands.map(({ id, label, icon: Icon, ...rest }) => (
      <button key={id} type="button" className="sb-art__button" aria-label={label} title={"shortcut" in rest ? `${label} (${rest.shortcut})` : label}
        disabled={disabled || (id === "paste" ? !canPaste : id !== "all" && !selected)} onClick={() => run(id)}>
        <Icon size={16} aria-hidden />
      </button>
    ))}
  </div>;
}

const handles = [
  ["nw", "Resize selection from top left"], ["n", "Resize selection from top"], ["ne", "Resize selection from top right"],
  ["w", "Resize selection from left"], ["e", "Resize selection from right"],
  ["sw", "Resize selection from bottom left"], ["s", "Resize selection from bottom"], ["se", "Resize selection from bottom right"], ["rotate", "Rotate selection"],
] as const;

export function BitmapSelectionOverlay({ box, position, showHandles, disabled, down, keyDown }: {
  box: BitmapBounds; position: Position; showHandles: boolean; disabled: boolean;
  down: (event: PointerEvent, handle: Handle) => void;
  keyDown: (event: KeyboardEvent, handle: Handle) => void;
}) {
  return <div className="sb-bitmap-selection" style={position(box)}>
    {showHandles && handles.map(([id, label]) => (
      <button key={id} type="button" className={`sb-bitmap-selection__handle sb-bitmap-selection__handle--${id}`}
        aria-label={label} aria-disabled={disabled} title={`${label} (drag or use arrow keys)`}
        onPointerDown={(event) => { if (!disabled) down(event, id); }} onKeyDown={(event) => { if (!disabled) keyDown(event, id); }} />
    ))}
  </div>;
}
