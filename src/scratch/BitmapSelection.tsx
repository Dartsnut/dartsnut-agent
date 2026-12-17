import { ClipboardPaste, Copy, CopyPlus, FlipHorizontal2, FlipVertical2, RotateCcw, RotateCw, Scan, Scissors, Trash2, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import type { ScratchArtwork } from "./artwork";
import { bitmapChanged, copyBitmap, unionBounds, type BitmapBounds, type BitmapFrame, type BitmapPoint } from "./bitmapPaint";
import { marqueeBounds, offsetBitmap, resizeBitmap, rotateBitmap, scaleBitmap, type BitmapCorner } from "./bitmapSelectionPixels";
import "./bitmapSelection.css";

// Own the clipboard per workspace, not per asset or per PNG revision. Never intercept text clipboard events.
const clipboard = new WeakMap<ScratchArtwork, BitmapFrame>();

type Selection = { patch: BitmapFrame; underlay?: BitmapFrame };
type Preview = { box?: BitmapBounds; floating?: Required<Selection> };
type Handle = BitmapCorner | "rotate";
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

export function useBitmapSelection(artwork: ScratchArtwork, base: BitmapFrame | undefined, revision: string | null, commit: (
  frame: BitmapFrame, onReplaced: (memberName: string) => void
) => void, report: (error: unknown) => void) {
  const [selected, setSelected] = useState<Selection>();
  const [preview, setPreview] = useState<Preview>();
  const [canPaste, setCanPaste] = useState(() => clipboard.has(artwork));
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

  function apply(underlay: BitmapFrame, patch: BitmapFrame | undefined, from?: BitmapBounds) {
    if (!base) return;
    const bounds = patch ? unionBounds(base.bounds, patch.bounds) : base.bounds;
    const result = !patch && underlay.bounds === bounds ? underlay : copyBitmap(underlay, bounds);
    if (patch) result.context.drawImage(patch.canvas, patch.bounds.x - bounds.x, patch.bounds.y - bounds.y);
    if (!(from && bitmapChanged(base, result, from)) && !(patch && bitmapChanged(base, result, patch.bounds))) {
      setSelected(patch ? { underlay, patch } : undefined);
      return;
    }
    commit(result, (memberName) => {
      echo.current = { memberName, selected: patch ? {
        underlay: offsetBitmap(underlay, -bounds.x, -bounds.y),
        patch: offsetBitmap(patch, -bounds.x, -bounds.y),
      } : undefined };
    });
  }

  function transform(patch: BitmapFrame) {
    if (base && selected && patch !== selected.patch) apply(clearPatch(base, selected), patch, selected.patch.bounds);
  }

  function command(id: Command): boolean {
    if (!base || drag.current) return false;
    try {
      if (id === "all") select(base.bounds);
      else if (id === "paste") {
        const copied = clipboard.get(artwork);
        if (!copied) return false;
        // Paste unscaled into the destination image, independent of either costume's density.
        const x = base.bounds.x + Math.floor((base.bounds.width - copied.bounds.width) / 2);
        const y = base.bounds.y + Math.floor((base.bounds.height - copied.bounds.height) / 2);
        apply(base, offsetBitmap(copied, x - copied.bounds.x, y - copied.bounds.y));
      } else {
        if (!selected) return false;
        const { patch } = selected;
        if (id === "clear") setSelected(undefined);
        else if (id === "delete" || id === "cut" || id === "copy") {
          if (id !== "delete") { clipboard.set(artwork, patch); setCanPaste(true); }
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
        } else moved = resizeBitmap(patch, transform, { x: dx, y: dy }, shiftKey, altKey);
        if (moved !== patch) {
          gesture.underlay ??= gesture.duplicate ? base : clearPatch(base, original);
          next = { floating: { patch: moved, underlay: gesture.underlay } };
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
      if (final?.floating) apply(final.floating.underlay, final.floating.patch, gesture.duplicate ? undefined : gesture.original?.patch.bounds);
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
        transform(handle === "rotate" ? rotateBitmap(patch, (arrow.x || arrow.y) * Math.PI / (event.shiftKey ? 4 : 12))
          : handle ? resizeBitmap(patch, handle, { x: arrow.x * step, y: arrow.y * step }, false, event.altKey)
          : offsetBitmap(patch, arrow.x * step, arrow.y * step));
      } catch (error) { report(error); }
    }
  }

  return {
    drag, start, update, end, cancel, command, key,
    hasSelection: Boolean(selected), canPaste,
    box: preview ? preview.floating?.patch.bounds ?? preview.box : selected?.patch.bounds,
    floating: preview?.floating,
  };
}

export function BitmapSelectionControls({ disabled, selected, canPaste, run }: {
  disabled: boolean; selected: boolean; canPaste: boolean; run: (command: Command) => void;
}) {
  return <div className="sb-bitmap-selection__commands" role="group" aria-label="Pixel selection actions">
    {commands.map(({ id, label, icon: Icon, ...rest }) => (
      <button key={id} type="button" className="sb-art__button" aria-label={label} title={"shortcut" in rest ? `${label} (${rest.shortcut})` : label}
        disabled={disabled || (id === "paste" ? !canPaste : id !== "all" && !selected)} onClick={() => run(id)}>
        <Icon size={16} aria-hidden />
      </button>
    ))}
  </div>;
}

const handles = [
  ["nw", "Resize selection from top left"], ["ne", "Resize selection from top right"],
  ["sw", "Resize selection from bottom left"], ["se", "Resize selection from bottom right"], ["rotate", "Rotate selection"],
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
