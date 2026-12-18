import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, ClipboardPaste, Copy, CopyPlus, FlipHorizontal2, FlipVertical2, Group, RotateCcw, RotateCw, Scan, Scissors, Trash2, Ungroup, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import type paper from "paper";
import type { ArtworkSurface } from "./ArtworkViewport";
import type { ScratchArtwork } from "./artwork";
import type { VectorPoint } from "./vectorGeometry";
import { arrangeSelection, copySelection, pasteSelection, prepareSelectionTransform, transformSelection, type SelectionTransform, type VectorSelectionRevision } from "./vectorArrangement";
import { bitmapClipboard, paintClipboard } from "./paintClipboard";
import { about, hitSelection, marqueeSelection, selectionBounds, selectionCenter, selectionMatrix, vectorBox, vectorSelectionScene, type VectorBox, type VectorHandle, type VectorSelectionItem } from "./vectorSelectionGeometry";
import type { VectorDocument, VectorFile } from "./vectorSvg";
import "./vectorSelection.css";

const storageKey = "scratch-vector-selection";
let remembered: Map<string, number[]> | undefined;

function revisionKey(artwork: ScratchArtwork, target: string | undefined, surface: ArtworkSurface, member = surface.appearance.memberName) {
  return JSON.stringify([artwork.identity.projectId, artwork.identity.fileName, target, surface.appearance.name, member]);
}

function selectionMemory() {
  if (!remembered) {
    try { remembered = new Map(JSON.parse(localStorage.getItem(storageKey) ?? "[]")); }
    catch { remembered = new Map(); /* View state is optional in private windows. */ }
  }
  return remembered;
}

export function vectorSelectionIndices(artwork: ScratchArtwork, target: string | undefined, surface: ArtworkSurface) {
  return selectionMemory().get(revisionKey(artwork, target, surface));
}

function remember(key: string, indices: number[]) {
  const memory = selectionMemory();
  memory.delete(key);
  if (indices.length) memory.set(key, indices);
  if (memory.size > 128) memory.delete(memory.keys().next().value!);
  try { localStorage.setItem(storageKey, JSON.stringify(Array.from(memory))); }
  catch { /* Undo and selection still work without persistent view storage. */ }
}

const commands = [
  ["group", "Group objects", Group, "Ctrl/⌘+G"], ["ungroup", "Ungroup objects", Ungroup, "Ctrl/⌘+Shift+G"],
  ["front", "Bring to front", ArrowUpToLine], ["forward", "Bring forward", ArrowUp],
  ["backward", "Send backward", ArrowDown], ["back", "Send to back", ArrowDownToLine],
  ["flipX", "Flip objects horizontally", FlipHorizontal2], ["flipY", "Flip objects vertically", FlipVertical2],
  ["left", "Rotate objects left", RotateCcw], ["right", "Rotate objects right", RotateCw],
  ["cut", "Cut objects", Scissors, "Ctrl/⌘+X"], ["copy", "Copy objects", Copy, "Ctrl/⌘+C"],
  ["paste", "Paste objects", ClipboardPaste, "Ctrl/⌘+V"], ["duplicate", "Duplicate objects", CopyPlus, "Ctrl/⌘+D"],
  ["delete", "Delete objects", Trash2, "Delete"], ["all", "Select all objects", Scan, "Ctrl/⌘+A"], ["clear", "Clear object selection", X, "Esc"],
] as const;
type Command = typeof commands[number][0];
const shortcuts: Record<string, Command> = { a: "all", c: "copy", d: "duplicate", g: "group", v: "paste", x: "cut" };
const arrows: Record<string, VectorPoint> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };
const handles = [
  ["nw", "top left", 0, 0], ["n", "top", 0.5, 0], ["ne", "top right", 1, 0], ["e", "right", 1, 0.5],
  ["se", "bottom right", 1, 1], ["s", "bottom", 0.5, 1], ["sw", "bottom left", 0, 1], ["w", "left", 0, 0.5], ["rotate", "", 0.5, 1],
] as const;

type Transform = VectorHandle | "move";
type Modifiers = { shiftKey: boolean; altKey: boolean };
type Drag = {
  id: number; host: HTMLDivElement; origin: ArtworkSurface; start: VectorPoint; client: VectorPoint;
  modifiers: Modifiers; last?: VectorPoint; items: readonly VectorSelectionItem[]; transform?: Transform;
  box?: VectorBox; duplicate: boolean; moved: boolean; frame: number | undefined;
  apply?: SelectionTransform;
};
type Preview = { box?: VectorBox; marquee?: boolean; revision?: VectorSelectionRevision };

type Options = {
  surface: ArtworkSurface; artwork: ScratchArtwork; targetName?: string; document?: VectorDocument;
  enabled: boolean; blocked: boolean; scope: () => paper.PaperScope;
  commit: (revision: VectorFile, origin: ArtworkSurface, onMember?: (member: string) => void) => Promise<boolean>;
  report: (error: unknown) => void; enable: () => void;
};

export function useVectorSelection({ surface, artwork, targetName, document, enabled, blocked, scope, commit, report, enable }: Options) {
  const hit = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag>();
  const [preview, setPreview] = useState<Preview>();
  const [uiPx, setUiPx] = useState(1);
  const [, refresh] = useState(0);
  const key = revisionKey(artwork, targetName, surface);
  const work = surface.view?.workBounds ?? { x: 0, y: 0, ...surface.sourceSize };
  const scene = useMemo(() => {
    if (!document || document.hasActiveContent || !enabled) return;
    try { return { value: vectorSelectionScene(document, scope(), surface.presentation) }; }
    catch (error) { return { error }; }
  }, [document, enabled, surface.presentation]);
  const indices = selectionMemory().get(key);
  const items = useMemo(() => {
    if (!Array.isArray(indices) || !scene?.value) return [];
    const selected = new Set(indices);
    return scene.value.items.filter(({ index }) => selected.has(index));
  }, [indices, scene]);
  const box = selectionBounds(items);
  const placement = { pivot: surface.rotationCenter, resolution: surface.appearance.bitmapResolution };
  const frozen = blocked || Boolean(scene?.error);

  function select(indices: number[]) {
    remember(key, indices);
    refresh((count) => count + 1);
  }

  function cancel() {
    const gesture = drag.current;
    if (!gesture) return;
    drag.current = undefined;
    if (gesture.frame !== undefined) cancelAnimationFrame(gesture.frame);
    if (gesture.host.hasPointerCapture(gesture.id)) gesture.host.releasePointerCapture(gesture.id);
    setPreview(undefined);
  }

  useLayoutEffect(() => { cancel(); }, [key, document, frozen, enabled]);
  useLayoutEffect(() => {
    const element = hit.current;
    if (!enabled || !element) return;
    const width = element.getBoundingClientRect().width;
    if (width > 0) setUiPx(work.width / width);
  }, [enabled, work.width]);
  useEffect(() => {
    if (!enabled) return;
    window.addEventListener("blur", cancel);
    return () => { window.removeEventListener("blur", cancel); cancel(); };
  }, [enabled]);

  function save(revision: VectorSelectionRevision | null, origin = surface, after?: () => void) {
    if (!revision) return;
    void commit(revision.file, origin, (member) => {
      remember(revisionKey(artwork, targetName, origin, member), revision.indices);
      after?.();
    });
  }

  function run(action: Command): boolean {
    if (!document || frozen || drag.current) return false;
    try {
      if (action === "all") {
        const all = scene?.value?.items ?? vectorSelectionScene(document, scope(), surface.presentation).items;
        select(all.map(({ index }) => index));
      } else if (action === "clear") select([]);
      else if (action === "paste") {
        const copied = paintClipboard.get(artwork);
        if (!copied) return false;
        const clip = copied.kind === "vector" ? copied.clip : bitmapClipboard(document, copied.frame, copied.resolution);
        const count = copied.kind === "vector" ? copied.count : 0;
        const offset = (count + 1) * 10 * placement.resolution;
        const scale = placement.resolution / clip.placement.resolution;
        const matrix = new DOMMatrix().translate(placement.pivot.x + offset, placement.pivot.y + offset).scale(scale).translate(-clip.placement.pivot.x, -clip.placement.pivot.y);
        save(pasteSelection(document, clip, matrix, placement), surface, () => { if (copied.kind === "vector") copied.count++; });
      } else {
        if (!box) return false;
        if (action === "copy" || action === "cut") {
          const clip = copySelection(document, items, placement);
          if (!clip) return false;
          const copy = () => { paintClipboard.set(artwork, { kind: "vector", clip, count: 0 }); refresh((count) => count + 1); };
          if (action === "copy") copy();
          else save(arrangeSelection(document, items, "delete", placement), surface, copy);
        } else if (action === "flipX" || action === "flipY" || action === "left" || action === "right" || action === "duplicate") {
          const step = 10 * placement.resolution;
          const matrix = action === "duplicate" ? new DOMMatrix().translate(step, step) : about(selectionCenter(box),
            action === "flipX" ? new DOMMatrix().scale(-1, 1) : action === "flipY" ? new DOMMatrix().scale(1, -1) : new DOMMatrix().rotate(action === "left" ? -90 : 90));
          save(transformSelection(document, scope(), items, matrix, placement, action === "duplicate"));
        } else save(arrangeSelection(document, items, action, placement));
      }
    } catch (error) { report(error); }
    return true;
  }

  const latest = useRef({ run, enable });
  latest.current = { run, enable };
  useEffect(() => {
    const pane = surface.view?.toolbarHost?.closest(".sb-art");
    if (!pane || frozen) return;
    const pasteFromRail = (event: Event) => {
      if (!(event instanceof window.KeyboardEvent) || event.defaultPrevented || event.isComposing || event.shiftKey || event.altKey
        || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "v" || !(event.target instanceof HTMLElement)
        || !event.target.matches("button[role='option'][aria-selected='true']") || !latest.current.run("paste")) return;
      event.preventDefault();
      latest.current.enable();
      if (hit.current) hit.current.focus({ preventScroll: true });
      else requestAnimationFrame(() => hit.current?.focus({ preventScroll: true }));
    };
    pane.addEventListener("keydown", pasteFromRail);
    return () => pane.removeEventListener("keydown", pasteFromRail);
  }, [surface.view?.toolbarHost, frozen]);

  function coordinate(event: Pick<PointerEvent, "clientX" | "clientY">): VectorPoint | null {
    if (surface.view) return surface.view.toSource(event.clientX, event.clientY);
    const rect = hit.current?.getBoundingClientRect();
    return rect?.width && rect.height ? { x: (event.clientX - rect.left) * work.width / rect.width, y: (event.clientY - rect.top) * work.height / rect.height } : null;
  }

  function begin(event: PointerEvent<HTMLElement>, handle?: VectorHandle) {
    const host = hit.current;
    if (!host || frozen || !scene?.value || drag.current || event.defaultPrevented || event.button !== 0 || !event.isPrimary) return;
    const point = coordinate(event);
    if (!point) return;
    let next = items;
    let transform: Transform | undefined = handle;
    if (!handle) {
      try {
        const result = hitSelection(scene.value, scope(), point);
        if (result) {
          transform = "move";
          const wasSelected = items.includes(result);
          next = event.shiftKey ? scene.value.items.filter((item) => item === result ? !wasSelected : items.includes(item))
            : wasSelected ? items : [result];
        } else next = event.shiftKey ? items : [];
      } catch (error) { report(error); return; }
    }
    event.preventDefault();
    (handle ? event.currentTarget : host).focus({ preventScroll: true });
    host.setPointerCapture(event.pointerId);
    const box = selectionBounds(next);
    drag.current = { id: event.pointerId, host, start: point, origin: surface, client: { x: event.clientX, y: event.clientY },
      modifiers: { shiftKey: event.shiftKey, altKey: event.altKey }, items: next, transform, box,
      duplicate: transform === "move" && event.altKey, moved: false, frame: undefined };
    setPreview({ box });
  }

  function render(active: Drag): Preview {
    const { items, start, last, box, transform, moved, modifiers, duplicate } = active;
    if (!document || !last || !moved && !duplicate) return { box };
    if (!transform) return { box: vectorBox(start, last), marquee: true };
    if (!box) return {};
    const matrix = selectionMatrix(transform, box, start, last, modifiers, placement, 4 * uiPx);
    active.apply ??= prepareSelectionTransform(document, scope(), items, placement, duplicate);
    const revision = active.apply?.(matrix);
    return { box: revision?.bounds ?? box, revision: revision ?? undefined };
  }

  function collect(active: Drag, event: PointerEvent<HTMLElement>) {
    active.last = coordinate(event) ?? active.last;
    active.modifiers = { shiftKey: event.shiftKey, altKey: event.altKey };
    active.moved ||= Math.hypot(event.clientX - active.client.x, event.clientY - active.client.y) >= 3;
  }

  function schedule(active: Drag) {
    if (active.frame !== undefined) return;
    active.frame = requestAnimationFrame(() => {
      active.frame = undefined;
      if (drag.current !== active) return;
      try { setPreview(render(active)); }
      catch { setPreview({ box: active.box }); /* Report a refused transform only if released. */ }
    });
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    collect(active, event);
    cancel();
    if (!scene?.value || frozen || active.origin.source !== surface.source) return;
    try {
      const final = render(active);
      if (final.revision) {
        select(active.items.map(({ index }) => index));
        save(final.revision, active.origin);
      } else if (final.marquee && final.box) {
        const found = new Set(marqueeSelection(scene.value, scope(), final.box));
        const original = new Set(active.items.map(({ index }) => index));
        select(scene.value.items.filter(({ index }) => found.has(index) !== original.has(index)).map(({ index }) => index));
      } else select(active.items.map(({ index }) => index));
    } catch (error) { report(error); }
  }

  function keys(event: KeyboardEvent, handle?: VectorHandle) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.target instanceof Element && event.target.closest("input,textarea,select,[contenteditable]")) return;
    const active = drag.current;
    if (active) {
      if (event.type === "keydown" && event.key === "Escape") {
        event.preventDefault(); event.stopPropagation(); cancel();
      } else if (event.key === "Shift" || event.key === "Alt") {
        active.modifiers = { shiftKey: event.shiftKey, altKey: event.altKey };
        schedule(active);
      }
      return;
    }
    if (event.type !== "keydown" || frozen) return;
    const modifier = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const action = modifier && !event.altKey ? event.shiftKey ? key === "g" ? "ungroup" : undefined : shortcuts[key]
      : !modifier && (key === "delete" || key === "backspace") ? "delete" : !modifier && key === "escape" ? "clear" : undefined;
    if (!enabled && action !== "all" && action !== "paste") return;
    const arrow = !modifier && arrows[event.key];
    if (action ? !run(action) : !arrow || !box || !document) return;
    event.preventDefault(); event.stopPropagation();
    if (!enabled) {
      enable();
      requestAnimationFrame(() => hit.current?.focus({ preventScroll: true }));
    }
    if (!action && arrow && box && document) {
      const step = (event.shiftKey ? 15 : 1) * placement.resolution;
      const delta = { x: step * arrow.x, y: step * arrow.y };
      const matrix = handle === "rotate" ? about(selectionCenter(box), new DOMMatrix().rotate((arrow.x || arrow.y) * (event.shiftKey ? 45 : 15)))
        : handle ? selectionMatrix(handle, box, { x: 0, y: 0 }, delta, { shiftKey: false, altKey: event.altKey }, placement)
        : new DOMMatrix().translate(delta.x, delta.y);
      try { save(transformSelection(document, scope(), items, matrix, placement)); }
      catch (error) { report(error); }
    }
  }

  const controls = <div className="sb-vector-tools sb-vector-selection-actions" role="group" aria-label="Object selection actions" tabIndex={0}>
    {commands.map(([id, label, Icon, shortcut]) => <button key={id} type="button" className="sb-art__button" aria-label={label}
      title={shortcut ? `${label} (${shortcut})` : label} disabled={frozen || (id === "paste" ? !paintClipboard.has(artwork) : id === "all" ? !scene?.value?.items.length
        : id === "group" ? items.length < 2 : id === "ungroup" ? !items.some(({ element }) => element.localName === "g") : !items.length)}
      onClick={() => { if (run(id)) hit.current?.focus({ preventScroll: true }); }}><Icon size={16} aria-hidden /></button>)}
  </div>;

  const displayed = preview ? preview.box : box;
  const overlay = <div className={`sb-vector-surface sb-vector-selection-surface${drag.current?.transform === "move" ? " sb-vector-selection-surface--moving" : ""}${frozen ? " sb-vector-surface--blocked" : ""}`} ref={hit} tabIndex={0} role="region"
    aria-label="Vector selection surface" aria-disabled={frozen}
    aria-description="Click an object or drag a marquee. Shift extends a selection; arrows nudge; Escape cancels."
    style={{ left: work.x, top: work.y, width: work.width, height: work.height, "--vector-ui-px": `${uiPx}px` } as CSSProperties}
    onPointerDown={(event) => begin(event)} onPointerMove={(event) => {
      const active = drag.current;
      if (active?.id === event.pointerId) { collect(active, event); schedule(active); }
    }} onPointerUp={finish} onPointerCancel={(event) => { if (drag.current?.id === event.pointerId) cancel(); }}
    onLostPointerCapture={(event) => { if (drag.current?.id === event.pointerId) cancel(); }}
    onKeyDown={(event) => keys(event)} onKeyUp={(event) => keys(event)} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) cancel(); }}>
    {displayed && <div className={`sb-vector-selection-box${preview?.marquee ? " sb-vector-selection-box--marquee" : preview ? " sb-vector-selection-box--dragging" : ""}`} style={{
      left: displayed.x - work.x, top: displayed.y - work.y, width: displayed.width, height: displayed.height,
    }}>
      {!preview?.marquee && handles.map(([handle, direction, x, y]) => {
        const label = handle === "rotate" ? "Rotate objects" : `Resize objects from ${direction}`;
        return <button key={handle} type="button" className={`sb-vector-selection-handle sb-vector-selection-handle--${handle}`} aria-label={label}
          style={{ left: `${x * 100}%`, top: `${y * 100}%`, "--handle-x": 1 - x, "--handle-y": handle === "rotate" ? 0.5 : 1 - y } as CSSProperties}
          title={`${label} (drag or use arrow keys)`} aria-disabled={frozen}
          onPointerDown={(event) => { event.stopPropagation(); begin(event, handle); }} onKeyDown={(event) => keys(event, handle)} />;
      })}
    </div>}
  </div>;

  const revision = preview?.revision;
  const image = revision?.bounds ? {
    url: `data:image/svg+xml,${encodeURIComponent(revision.file.xml)}`,
    style: revision.file.placement ? {
      position: "absolute", left: Math.min(0, Math.floor(revision.bounds.x)), top: Math.min(0, Math.floor(revision.bounds.y)),
      width: Math.max(surface.sourceSize.width, Math.ceil(revision.bounds.x + revision.bounds.width)) - Math.min(0, Math.floor(revision.bounds.x)),
      height: Math.max(surface.sourceSize.height, Math.ceil(revision.bounds.y + revision.bounds.height)) - Math.min(0, Math.floor(revision.bounds.y)),
    } satisfies CSSProperties : undefined,
  } : undefined;
  return { controls, overlay, image, keys, error: scene?.error, elements: items.map(({ element }) => element),
    objects: items.flatMap(({ objects }) => objects), commitStyle: (file: VectorFile) => save({ file, indices: items.map(({ index }) => index) }) };
}
