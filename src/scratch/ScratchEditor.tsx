import { Cat, Plus, Trash2 } from "lucide-react";
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { BlockStack, CATEGORY_ORDER, type BlockEditor, EditorContext, PaletteBlock, WidgetSpritesContext, categoryName } from "./BlockView";
import { scriptBlockNotice, widgetCanAuthor } from "./blockRestrictions";
import { applyDrop } from "./drop";
import { MOUTH_INDENT } from "./blockShape";
import { canConnectValue, type Connection, nearestConnection, type Point } from "./snap";
import { carriedBlocks, deleteBlock, moveBlockChain, moveBlockChainToSprite, renameParameter, serialize, setField, setInputValue, type NewBlock, type ScratchManifest } from "./edit";
import { createEditorSession, type ScratchAssetAddition, type ScratchDraft } from "./editorSession";
import { dataPaletteBlocks, flyoutOpcodes, paletteBlockSpec } from "./paletteDefaults";
import { createData, dataReferences, deleteData, renameData } from "./data";
import { DataControls } from "./DataControls";
import { SpriteDialog } from "./SpriteDialog";
import { SpriteInspector } from "./SpriteInspector";
import { readSpriteProperties, updateSpriteProperty } from "./spriteProperties";
import { addSprite, deleteSprite, insertImportedSprite, renameSprite } from "./sprites";
import { parseManifest } from "./manifestJson";
import { blockDefinition, categoryColour } from "./vocabulary";
import { appendImportedAsset, bytesToBase64, readLocalScratchFile, type PrepareScratchAssetResult, type ScratchAssetInput } from "./assetImport";
import { changeAppearance } from "./appearance";
import { ArtworkPane } from "./ArtworkPane";
import { ArtworkThumbnail } from "./ArtworkViewport";
import { PaintSurface } from "./PaintSurface";
import { createScratchArtwork, type ReadScratchArtwork } from "./artwork";
import { prepareLocalSprite, type ExportScratchArtwork, type PrepareScratchSprite } from "./artworkExchange";
import { type ScratchJsonResult, type ScratchProjectIdentity, type ScratchTarget, orderedTargets, readProject, scriptsOf } from "./project";
import { SCRATCH_RUN_TARGETS, type ScratchRunTarget } from "./runTarget";

type LoadState =
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "ready"; identity: ScratchProjectIdentity; manifest: ScratchManifest; runTarget: ScratchRunTarget };

type SaveProject = (payload: ScratchDraft & ScratchProjectIdentity) => Promise<{ ok: boolean; reason?: string; message?: string; retired?: ScratchAssetAddition[] }>;
type PrepareAsset = (payload: ScratchAssetInput) => Promise<PrepareScratchAssetResult>;
type ChangeRunTarget = (identity: ScratchProjectIdentity, target: ScratchRunTarget) => Promise<{ previewError?: string } | null>;

export type ScratchEditorHandle = {
  flush: () => Promise<boolean>;
  lock: (locked: boolean) => void;
};

/**
 * Where the dragged block is drawn relative to the pointer.
 *
 * The horizontal nudge is what makes the carried block read as *held*; the
 * vertical one is zero on purpose. Which side of a bar the drop lands on is
 * decided by the pointer's own height, and a grab offset there would put the
 * halfway line of every bar out of reach of the pointer that is aiming at it.
 */
const GHOST_OFFSET = { x: 12, y: 12 };
const PROBE_OFFSET = { x: GHOST_OFFSET.x, y: 0 };

function connectionsIn(root: HTMLElement, drag: Drag, target: ScratchTarget): Connection[] {
  const found: Connection[] = [];
  for (const element of root.querySelectorAll<HTMLElement>("[data-drop]")) {
    const key = element.dataset.drop;
    if (!key) continue;
    const ownerId = element.closest<HTMLElement>("[data-block-id]")?.dataset.blockId;
    if (!ownerId || target.blocks[ownerId]?.shadow) continue;
    if (drag.kind === "canvas" && (drag.carried.has(ownerId) || element.dataset.valueOccupied === "true")) continue;
    if (key.startsWith("after:") && blockDefinition(target.blocks[ownerId]?.opcode)?.shape === "cap") continue;
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    let depth = 0;
    for (let parent = element.parentElement; parent && parent !== root; parent = parent.parentElement) {
      if (parent.dataset.drop) depth += 1;
    }
    const valueSlot = key.startsWith("input:");
    found.push(
      valueSlot
        ? {
            key,
            left: rect.left,
            right: rect.right,
            y: rect.top + rect.height / 2,
            top: rect.top,
            bottom: rect.bottom,
            depth,
            valueKind: element.dataset.valueKind as Connection["valueKind"],
          }
        : key.startsWith("mouth:")
          ? { key, left: rect.left + MOUTH_INDENT, right: rect.right, y: rect.top }
          : { key, left: rect.left, right: rect.right, y: rect.bottom },
    );
  }
  return found;
}

function contains(element: HTMLElement | null, { x, y }: Point): boolean {
  const rect = element?.getBoundingClientRect();
  return Boolean(rect && x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom);
}

/**
 * The app's own block editor (#37, #38).
 *
 * It draws the project the file holds — every sprite, every stack, every block,
 * including the ones the palette would never offer — and marks what the device
 * does not run (ADR-0006). The palette is the restricted half: only what the
 * engine implements, so the editor cannot author a script that silently no-ops.
 *
 * Editing happens on the manifest itself, not on the view model it is drawn
 * from, so a drag changes one block and everything else in the file — costumes,
 * variables, comments, blocks the canvas marks — survives the save.
 */
export function ScratchEditor({
  readProject: load,
  saveProject,
  changeRunTarget,
  onSelectedRunTarget,
  prepareAsset,
  readArtwork,
  prepareSprite,
  saveArtwork,
  onDraggingChange,
  attachHandle,
  spriteHost,
}: {
  readProject: () => Promise<ScratchJsonResult>;
  saveProject?: SaveProject;
  changeRunTarget?: ChangeRunTarget;
  onSelectedRunTarget?: (selection: { projectId: string; runTarget: ScratchRunTarget }) => void;
  prepareAsset?: PrepareAsset;
  readArtwork?: ReadScratchArtwork;
  prepareSprite?: PrepareScratchSprite;
  saveArtwork?: ExportScratchArtwork;
  /** Told when a palette drag starts and settles, so the run controls can wait. */
  onDraggingChange?: (dragging: boolean) => void;
  attachHandle?: (editor: ScratchEditorHandle | null) => void;
  spriteHost?: HTMLElement | null;
}) {
  const [state, setState] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    load()
      .then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          setState({ status: "failed", message: result.message });
          return;
        }
        const manifest = parseManifest(result.projectJson);
        setState({ status: "ready", identity: result.identity, manifest, runTarget: result.runTarget });
      })
      .catch((error: unknown) => {
        if (!cancelled) setState({ status: "failed", message: error instanceof Error ? error.message : String(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [load]);

  useEffect(() => {
    if (state.status === "ready") onSelectedRunTarget?.({ projectId: state.identity.projectId, runTarget: state.runTarget });
  }, [state, onSelectedRunTarget]);

  if (state.status === "loading") return <div className="sb-editor--message">Loading the project…</div>;
  if (state.status === "failed") return <div className="sb-editor--message">{state.message}</div>;
  return (
    <ScratchEditorView
      identity={state.identity}
      manifest={state.manifest}
      saveProject={saveProject}
      runTarget={state.runTarget}
      onRunTargetChange={changeRunTarget && (async (target) => {
        const result = await changeRunTarget(state.identity, target);
        if (result) {
          setState((current) => current.status === "ready" && current.identity === state.identity
            ? { ...current, runTarget: target } : current);
        }
        return result;
      })}
      prepareAsset={prepareAsset}
      readArtwork={readArtwork}
      prepareSprite={prepareSprite}
      saveArtwork={saveArtwork}
      onDraggingChange={onDraggingChange}
      attachHandle={attachHandle}
      spriteHost={spriteHost}
    />
  );
}

type Drag = { opcode: string; pointerId: number; start: Point; grab: Point } & (
  | { kind: "palette"; spec: NewBlock }
  | { kind: "canvas"; blockId: string; carried: ReadonlySet<string> }
);

type DragPreview = { origin: Point; drop: string | null; sprite: string | null };

/** One loaded document owns the palette, canvas, and sprite selection. */
export function ScratchEditorView({
  identity,
  manifest: initialManifest,
  saveProject,
  runTarget,
  onRunTargetChange,
  prepareAsset,
  readArtwork,
  prepareSprite,
  saveArtwork,
  onDraggingChange,
  attachHandle,
  spriteHost,
}: {
  identity: ScratchProjectIdentity;
  manifest: ScratchManifest;
  saveProject?: SaveProject;
  runTarget: ScratchRunTarget;
  onRunTargetChange?: (target: ScratchRunTarget) => Promise<{ previewError?: string } | null>;
  prepareAsset?: PrepareAsset;
  readArtwork?: ReadScratchArtwork;
  prepareSprite?: PrepareScratchSprite;
  saveArtwork?: ExportScratchArtwork;
  onDraggingChange?: (dragging: boolean) => void;
  attachHandle?: (editor: ScratchEditorHandle | null) => void;
  spriteHost?: HTMLElement | null;
}) {
  const [manifest, setManifest] = useState(initialManifest);
  const manifestRef = useRef(manifest);
  const [, refreshSession] = useState(0);
  const [session] = useState(() => createEditorSession(serialize(initialManifest), () => refreshSession((value) => value + 1)));
  const draft = session.current;
  const { dirty, saving, error: saveMessage } = session;
  const [switchingTarget, setSwitchingTarget] = useState(false);
  const [targetError, setTargetError] = useState<string | null>(null);
  async function selectRunTarget(next: ScratchRunTarget) {
    if (!onRunTargetChange || switchingTarget || next === runTarget) return;
    setSwitchingTarget(true);
    setTargetError(null);
    try {
      const result = await onRunTargetChange(next);
      setTargetError(result?.previewError ?? null);
    } catch (error) {
      setTargetError(`Could not change run target. ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setSwitchingTarget(false);
    }
  }
  const editorRootRef = useRef<HTMLDivElement | null>(null);
  const leaving = useRef(false);
  const saveImmediately = useRef(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [mode, setMode] = useState<"scripts" | "paint">("scripts");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [transferError, setTransferError] = useState<string | null>(null);
  const [invalidSpriteName, setInvalidSpriteName] = useState<string | null>(null);
  const spriteNameErrorId = useId();
  const [importingSound, setImportingSound] = useState(false);
  const [assetError, setAssetError] = useState<string | null>(null);
  const soundInputRef = useRef<HTMLInputElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const query = window.matchMedia("(max-width: 1100px)");
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const [preview, setPreview] = useState<DragPreview | null>(null);
  const paletteRef = useRef<HTMLElement | null>(null);
  const canvasWrapRef = useRef<HTMLElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const refreshDragConnections = useRef<(() => void) | null>(null);
  const spritePanelRef = useRef<HTMLElement | null>(null);
  const attachSpritePanel = useCallback((panel: HTMLElement | null) => {
    spritePanelRef.current = panel;
    if (panel) panel.inert = leaving.current;
  }, []);
  const revealMovedBlock = useRef<string | null>(null);

  const targets = useMemo(() => orderedTargets(readProject(manifest)), [manifest, draft]);
  const [selectedName, setSelectedName] = useState<string | null>(
    targets.find((target) => !target.isStage)?.name ?? targets[0]?.name ?? null,
  );
  const selected = targets.find((target) => target.name === selectedName) ?? targets[0] ?? null;
  const isWidget = SCRATCH_RUN_TARGETS[runTarget].role === "widget";
  const widgetSprites = useMemo(() => {
    if (!isWidget) return null;
    const names: string[] = [];
    for (const target of targets) if (!target.isStage && target.name !== selected?.name) names.push(target.name);
    return names;
  }, [isWidget, targets, selected?.name]);
  useLayoutEffect(() => {
    canvasWrapRef.current?.scrollTo(0, 0);
    const id = revealMovedBlock.current;
    if (id === null) return;
    revealMovedBlock.current = null;
    canvasRef.current?.querySelector(`[data-block-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected?.name]);

  // Apply edits to the current authored state and record new bytes with that manifest.
  const editNow = useCallback(<T,>(change: (draft: ScratchManifest) => T, additions?: readonly ScratchAssetAddition[]): T => {
    const current = manifestRef.current;
    const result = change(current);
    if (result !== false && result !== null && session.record(serialize(current), additions)) {
      setTransferError(null);
    }
    return result;
  }, [session]);

  const edit = useCallback(<T,>(change: (draft: ScratchManifest) => T, additions?: readonly ScratchAssetAddition[]) =>
    session.afterPaint(() => editNow(change, additions)), [editNow, session]);

  const artwork = useMemo(() => readArtwork && prepareAsset ? createScratchArtwork({
    identity,
    session,
    getManifest: () => manifestRef.current,
    edit: (change, additions) => editNow((draft) => {
      const result = change(draft);
      if (result !== false && result !== null) saveImmediately.current = true;
      return result;
    }, additions),
    isLocked: () => leaving.current,
    read: readArtwork,
    prepare: prepareAsset,
  }) : null, [editNow, identity, prepareAsset, readArtwork, session]);

  const stepHistory = useCallback((direction: "undo" | "redo") => {
    if (drag || importingSound || leaving.current) return;
    void session.afterPaint(() => {
      const previous = session[direction]();
      if (previous === null) return;
      saveImmediately.current = true;
      manifestRef.current = parseManifest(previous);
      setManifest(manifestRef.current);
      setTransferError(null);
    });
  }, [drag, importingSound, session]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return;
      if (event.target instanceof Element && event.target.closest("input, textarea, [contenteditable]")) return;
      const key = event.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      event.preventDefault();
      stepHistory(key === "y" || event.shiftKey ? "redo" : "undo");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [stepHistory]);

  const carriedDrag = preview && drag?.kind === "canvas" ? drag : null;

  const editor = useMemo<BlockEditor>(
    () => ({
      carried: carriedDrag?.carried,
      draggedHead: carriedDrag?.blockId,
      setInput: (blockId, inputName, text) => {
        if (selected) edit((draft) => setInputValue(draft, selected.name, blockId, inputName, text));
      },
      setField: (blockId, fieldName, value, dataId) => {
        if (selected) edit((draft) => setField(draft, selected.name, blockId, fieldName, value, dataId));
      },
      renameParameter: (proccode, index, name) => {
        // A custom block is callable from any sprite, so this one walks every
        // target rather than the selected one.
        edit((draft) => renameParameter(draft, proccode, index, name));
      },
      remove: (blockId) => {
        if (selected) edit((draft) => deleteBlock(draft, selected.name, blockId));
      },
    }),
    [selected, edit, carriedDrag],
  );

  const dragging = drag !== null;
  useEffect(() => {
    onDraggingChange?.(dragging);
  }, [dragging, onDraggingChange]);
  // A drag cannot outlive the surface it started on, so an unmount settles it.
  useEffect(() => () => onDraggingChange?.(false), [onDraggingChange]);
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = canvasWrapRef.current;
    if (!drag || !selected || !canvas || !wrap) return;
    const shape = blockDefinition(drag.opcode)?.shape ?? "stack";
    let pointer = drag.start;
    let moved = false;
    let connections: Connection[] = [];

    const measure = () => {
      // The in-flow gap must not shift the geometry it is measured against.
      canvas.classList.add("sb-canvas--measuring");
      try {
        connections = connectionsIn(canvas, drag, selected).filter(({ key, valueKind }) =>
          valueKind ? canConnectValue(shape, valueKind) :
            !key.startsWith("input:") && (shape === "stack" || (drag.kind === "canvas" && shape === "cap")),
        );
      } finally {
        canvas.classList.remove("sb-canvas--measuring");
      }
    };
    const dropAt = (point: Point) => contains(wrap, point)
      ? nearestConnection(connections, drag.kind === "palette" ? { x: point.x + PROBE_OFFSET.x, y: point.y } : point)?.key ?? null
      : null;
    const originAt = ({ x, y }: Point) => ({ x: x - drag.grab.x, y: y - drag.grab.y });
    const spriteAt = ({ x, y }: Point): string | null => {
      if (drag.kind !== "canvas") return null;
      const tile = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-sprite-drop]");
      return tile && spritePanelRef.current?.contains(tile) ? tile.dataset.spriteDrop ?? null : null;
    };
    const updatePreview = () => setPreview({ origin: originAt(pointer), drop: dropAt(pointer), sprite: spriteAt(pointer) });
    const refresh = () => {
      measure();
      if (moved) updatePreview();
    };
    const move = (event: PointerEvent) => {
      if (event.pointerId !== drag.pointerId) return;
      pointer = { x: event.clientX, y: event.clientY };
      if (!moved && Math.hypot(pointer.x - drag.start.x, pointer.y - drag.start.y) < 3) return;
      moved = true;
      updatePreview();
    };
    const cancel = () => {
      setDrag(null);
      setPreview(null);
    };
    const finish = (event: PointerEvent) => {
      if (event.pointerId !== drag.pointerId) return;
      if (leaving.current) return cancel();
      const point = { x: event.clientX, y: event.clientY };
      if (!moved && Math.hypot(point.x - drag.start.x, point.y - drag.start.y) < 3) return cancel();
      const sprite = spriteAt(point);
      if (drag.kind === "canvas" && sprite !== null) {
        void edit((draft) => {
          const reason = moveBlockChainToSprite(draft, selected.name, drag.blockId, sprite);
          if (reason) setTransferError(reason);
          return reason === null;
        }).then((moved) => {
          if (moved) {
            revealMovedBlock.current = drag.blockId;
            setSelectedName(sprite);
          }
        });
      } else if (drag.kind === "canvas" && contains(paletteRef.current, point)) {
        edit((draft) => moveBlockChain(draft, selected.name, drag.blockId, { kind: "delete" }));
      } else if (contains(wrap, point)) {
        measure();
        const drop = dropAt(point);
        const rect = canvas.getBoundingClientRect();
        const origin = drag.kind === "canvas" ? originAt(point) : { x: point.x - GHOST_OFFSET.x, y: point.y - GHOST_OFFSET.y };
        const at = { x: Math.max(0, Math.round(origin.x - rect.left)), y: Math.max(0, Math.round(origin.y - rect.top)) };
        if (drag.kind === "palette") {
          edit((draft) => applyDrop(draft, selected.name, drag.spec, drop, at));
        } else {
          const [kind, blockId, inputName] = drop?.split(":") ?? [];
          const destination = kind === "after" ? { kind, blockId: drop!.slice(6) } as const
            : kind === "mouth" || kind === "input" ? { kind, blockId, inputName } as const
            : { kind: "free", ...at } as const;
          edit((draft) => moveBlockChain(draft, selected.name, drag.blockId, destination));
        }
      }
      cancel();
    };
    const onCancel = (event: PointerEvent) => {
      if (event.pointerId === drag.pointerId) cancel();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    measure();
    refreshDragConnections.current = refresh;
    wrap.addEventListener("scroll", refresh, { passive: true });
    window.addEventListener("resize", refresh);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", cancel);
    return () => {
      refreshDragConnections.current = null;
      wrap.removeEventListener("scroll", refresh);
      window.removeEventListener("resize", refresh);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", cancel);
    };
  }, [drag, selected, edit]);

  useLayoutEffect(() => {
    // Lifting a nested reporter changes the size of its parent and source socket.
    if (carriedDrag) refreshDragConnections.current?.();
  }, [carriedDrag]);

  const startDrag = (spec: NewBlock) => (event: React.PointerEvent) => {
    if (drag || leaving.current || !selected || event.button !== 0) return;
    event.preventDefault();
    setDrag({ kind: "palette", spec, opcode: spec.opcode, pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, grab: { x: -GHOST_OFFSET.x, y: -GHOST_OFFSET.y } });
  };

  const startCanvasDrag = (event: React.PointerEvent) => {
    if (drag || leaving.current || !selected || event.button !== 0 || !(event.target instanceof Element)) return;
    const surface = event.target.closest<HTMLElement>(".sb-block");
    if (!surface || event.target.closest("button, input, select")) return;
    if (event.target.closest(".sb-mouth")?.closest(".sb-block") === surface) return;
    const blockId = surface.dataset.blockId;
    const block = blockId ? selected.blocks[blockId] : undefined;
    if (!blockId || !block || block.shadow) return;
    const carried = carriedBlocks(manifest, selected.name, blockId);
    if (!carried) return;
    const rect = surface.getBoundingClientRect();
    const start = { x: event.clientX, y: event.clientY };
    event.preventDefault();
    setTransferError(null);
    setDrag({ kind: "canvas", opcode: block.opcode, blockId, carried, pointerId: event.pointerId, start, grab: { x: start.x - rect.left, y: start.y - rect.top } });
  };

  const write = useCallback(async (draft: ScratchDraft) => {
    if (!saveProject) return;
    const result = await saveProject({ ...identity, ...draft });
    if (!result.ok) throw new Error(result.message ?? result.reason ?? "The project file could not be saved.");
    return result.retired;
  }, [identity, saveProject]);
  const flush = useCallback(() => session.flush(write), [session, write]);

  useEffect(() => {
    if (!dirty) saveImmediately.current = false;
    if (!saveProject || !dirty || dragging || saving || saveMessage) return;
    const timer = window.setTimeout(() => {
      if (session.current !== draft || leaving.current) return;
      saveImmediately.current = false;
      void session.save(write);
    }, saveImmediately.current ? 0 : 650);
    return () => window.clearTimeout(timer);
  }, [dirty, draft, dragging, saveMessage, saveProject, saving, session, write]);

  useLayoutEffect(() => {
    if (!attachHandle) return;
    attachHandle({
      flush,
      lock: (locked) => {
        const root = editorRootRef.current;
        const panel = spritePanelRef.current;
        if (locked) {
          const active = document.activeElement;
          if (active instanceof HTMLElement && (root?.contains(active) || panel?.contains(active))) active.blur();
          setDrag(null);
          setPreview(null);
          setConfirmDelete(false);
        }
        leaving.current = locked;
        if (root) root.inert = locked;
        if (panel) panel.inert = locked;
      },
    });
    return () => attachHandle(null);
  }, [attachHandle, flush]);

  const stage = targets.find((target) => target.isStage);
  const appearances = selected?.appearances;
  const spriteActionsDisabled = dragging || importingSound;
  const targetButton = (target: ScratchTarget) => (
    <button
      key={target.name}
      type="button"
      className="sb-target"
      aria-pressed={target === selected}
      title={target.isStage ? "Stage" : target.name}
      disabled={spriteActionsDisabled}
      onClick={() => setSelectedName(target.name)}
    >
      {target.appearances.active && <ArtworkThumbnail artwork={artwork} appearance={target.appearances.active} />}
      <span className="sb-target__name">{target.isStage ? "Stage" : target.name}</span>
    </button>
  );
  const dock = narrow ? null : spriteHost;
  const selectedSprite = selected && !selected.isStage ? selected : null;
  const spriteProperties = selectedSprite ? readSpriteProperties(manifest, selectedSprite.name) : null;
  const nameInvalid = selectedSprite !== null && invalidSpriteName === selectedSprite.name;
  const importSound = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file || !prepareAsset || !selectedSprite || spriteActionsDisabled || leaving.current) return;
    const targetName = selectedSprite.name;
    setAssetError(null);
    setImportingSound(true);
    try {
      await session.runPending(async () => {
        const bytesBase64 = bytesToBase64(await readLocalScratchFile(file));
        const result = await prepareAsset({ fileName: file.name, kind: "sound", bytesBase64 });
        if (!result.ok) throw new Error(result.message || result.reason);
        await edit((draft) => appendImportedAsset(draft, targetName, "sound", result.asset), [{ name: result.asset.md5ext, bytesBase64 }]);
      });
    } catch (error: unknown) {
      setAssetError(error instanceof Error ? error.message : String(error));
    } finally {
      setImportingSound(false);
    }
  };
  const importSprite = prepareSprite && (async (file: File) => {
    if (leaving.current) return;
    setTransferError(null);
    try {
      await session.runPending(async () => {
        const { target, additions } = await prepareLocalSprite(file, prepareSprite);
        const name = await edit((draft) => insertImportedSprite(draft, target), additions);
        if (name !== false) setSelectedName(name);
      });
    } catch (error: unknown) {
      setTransferError(`Could not import sprite. ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  const spritePanel = (
    <section ref={attachSpritePanel} className={`sb-targets${dock ? "" : " sb-targets--inline"}`} aria-label="Sprites and stage">
      <label className="sb-targets__info">
        Sprite
        <input
          key={selectedSprite?.name}
          type="text"
          aria-label="Sprite name"
          aria-invalid={nameInvalid}
          aria-describedby={nameInvalid ? spriteNameErrorId : undefined}
          placeholder="Name"
          defaultValue={selectedSprite?.name ?? ""}
          disabled={!selectedSprite || spriteActionsDisabled}
          onChange={() => setInvalidSpriteName(null)}
          onBlur={async ({ currentTarget }) => {
            if (!selectedSprite || currentTarget.value === selectedSprite.name) return;
            const name = currentTarget.value.trim();
            if (name !== selectedSprite.name && await edit((draft) => renameSprite(draft, selectedSprite.name, name))) {
              setSelectedName(name);
              return;
            }
            setInvalidSpriteName(name === selectedSprite.name ? null : selectedSprite.name);
            currentTarget.value = selectedSprite.name;
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key !== "Enter" && event.key !== "Escape") return;
            event.preventDefault();
            if (event.key === "Escape" && selectedSprite) {
              event.currentTarget.value = selectedSprite.name;
              setInvalidSpriteName(null);
            }
            event.currentTarget.blur();
          }}
        />
      </label>
      {nameInvalid ? <p id={spriteNameErrorId} className="sb-targets__error" role="alert">Choose a non-empty, available sprite name.</p> : null}
      {selectedSprite && spriteProperties ? (
        <SpriteInspector
          key={selectedSprite.name}
          properties={spriteProperties}
          disabled={spriteActionsDisabled}
          onEdit={(key, value) => edit((draft) => {
            const result = updateSpriteProperty(draft, selectedSprite.name, key, value);
            if (result === true) saveImmediately.current = true;
            return result;
          })}
        />
      ) : null}
      {assetError ? <p className="sb-targets__error" role="alert">Could not import sound. {assetError}</p> : null}
      <div className="sb-targets__assets">
        <button type="button" className="sb-targets__asset" disabled={!selectedSprite || spriteActionsDisabled || !prepareAsset} onClick={() => soundInputRef.current?.click()}>{importingSound ? "Importing sound…" : "Import sound"}</button>
        <input ref={soundInputRef} className="sb-targets__file" type="file" accept=".wav" aria-label="Choose sound file" disabled={!selectedSprite || spriteActionsDisabled || !prepareAsset} onChange={(event) => void importSound(event)} />
      </div>
      <div className="sb-targets__body">
        <div className="sb-targets__list">
          <div className="sb-targets__sprites">
            {targets.filter((target) => !target.isStage).map((target) => (
              <div className="sb-targets__tile" key={target.name} data-sprite-drop={target === selected ? undefined : target.name} data-drop-active={preview?.sprite === target.name ? "true" : undefined}>
                {targetButton(target)}
                {target === selectedSprite ? (
                  <button type="button" className="sb-target-action sb-target-action--delete" aria-label={`Delete sprite ${target.name}`} title="Delete sprite" disabled={spriteActionsDisabled} onClick={() => setConfirmDelete(true)}>
                    <Trash2 size={13} aria-hidden />
                  </button>
                ) : null}
              </div>
            ))}
          </div>
          <button type="button" className="sb-target-action sb-target-action--add" aria-label="Add blank sprite" title="Add blank sprite" disabled={spriteActionsDisabled || !Array.isArray(manifest.targets)} onClick={async () => {
            const name = await edit(addSprite);
            if (name) setSelectedName(name);
          }}>
            <Cat size={19} aria-hidden />
            <Plus size={10} aria-hidden />
          </button>
        </div>
        {stage ? <div className="sb-targets__stage">{targetButton(stage)}</div> : null}
      </div>
    </section>
  );

  return (
    <div ref={editorRootRef} className={`sb-editor${dragging ? " sb-editor--dragging" : ""}`}>
      <header className="sb-editor__bar" data-tauri-drag-region="deep">
        <span className="sb-editor__file">{identity.fileName}</span>
        <select
          className="sb-editor__save sb-editor__run-target"
          aria-label="Run target"
          data-tauri-drag-region="false"
          value={runTarget}
          disabled={!onRunTargetChange || spriteActionsDisabled || switchingTarget}
          onChange={(event) => void selectRunTarget(event.currentTarget.value as ScratchRunTarget)}
        >
          {(Object.keys(SCRATCH_RUN_TARGETS) as ScratchRunTarget[]).map((target) => (
            <option key={target} value={target}>{SCRATCH_RUN_TARGETS[target].label}</option>
          ))}
        </select>
        <button type="button" className="sb-editor__save" data-tauri-drag-region="false" onClick={() => stepHistory("undo")} disabled={spriteActionsDisabled || !session.canUndo}>Undo</button>
        <button type="button" className="sb-editor__save" data-tauri-drag-region="false" onClick={() => stepHistory("redo")} disabled={spriteActionsDisabled || !session.canRedo}>Redo</button>
        {saveMessage ? <span className="sb-editor__save-error" role="alert">Could not save. {saveMessage}</span> : null}
        {saveProject && saveMessage ? (
          <button
            type="button"
            className="sb-editor__save"
            data-tauri-drag-region="false"
            onClick={() => {
              session.retryPaint();
              void flush();
            }}
            disabled={dragging || saving}
          >
            Retry save
          </button>
        ) : null}
        {session.paintError && <button type="button" className="sb-editor__save" onClick={session.discardPaint}>
          Discard failed paint edit
        </button>}
        {transferError ? <span className="sb-editor__save-error" role="alert">{transferError}</span> : null}
        {targetError ? <span className="sb-editor__save-error" role="alert">{targetError}</span> : null}
        <span className="sb-editor__note" role="status" aria-live="polite">
          {switchingTarget ? "Switching preview…" : saving ? "Saving…" : dirty ? "Unsaved edits" : "Saved"}
        </span>
      </header>
      <div className="sb-editor__modes" role="group" aria-label="Scratch editor view">
        <button type="button" className="sb-art__button" aria-pressed={mode === "scripts"} disabled={dragging} onClick={() => setMode("scripts")}>Scripts</button>
        <button type="button" className="sb-art__button" aria-pressed={mode === "paint"} disabled={dragging} onClick={() => setMode("paint")}>Paint</button>
      </div>
      {mode === "paint" ? selected && appearances ? (
        <div className="sb-editor__body sb-editor__body--paint">
          <ArtworkPane
            key={selected.name}
            targetName={selected.name}
            isStage={selected.isStage}
            entries={appearances.entries}
            active={appearances.active}
            artwork={artwork}
            otherSprites={targets.filter((target) => !target.isStage && target !== selected).map((target) => target.name)}
            importSprite={importSprite}
            saveArtwork={saveArtwork}
            artboard={SCRATCH_RUN_TARGETS[runTarget]}
            disabled={spriteActionsDisabled}
            onChange={(entry, action) => edit((draft) => changeAppearance(draft, entry, action))}
            renderArtwork={artwork ? (surface) => <PaintSurface surface={surface} artwork={artwork} disabled={spriteActionsDisabled || session.painting} targetName={selected.name} /> : undefined}
          />
        </div>
      ) : <div className="sb-editor--message">No sprite or stage to paint.</div> : (
      <div className="sb-editor__body">
        <Palette
          runTarget={runTarget}
          widgetSprites={widgetSprites}
          paletteRef={paletteRef}
          onDragStart={startDrag}
          dataControls={selected ? (opcodes) => {
            const blocks = dataPaletteBlocks(opcodes, selected.data ?? []);
            return (
              <DataControls
                key={selected.name}
                data={selected.data ?? []}
                variableBlocks={blocks.filter((spec) => typeof spec.fields?.VARIABLE?.[1] === "string")}
                listBlocks={blocks.filter((spec) => typeof spec.fields?.LIST?.[1] === "string")}
                targetName={selected.name}
                stageName={stage?.name}
                disabled={spriteActionsDisabled}
                onCreate={(owner, kind, name) => edit((draft) => createData(draft, owner, kind, name))}
                onRename={(entry, name) => edit((draft) => renameData(draft, entry, name))}
                onDelete={(entry) => edit((draft) => deleteData(draft, entry))}
                countReferences={(entry) => dataReferences(manifest, entry)}
                onDragStart={startDrag}
              />
            );
          } : undefined}
        />
        <WidgetSpritesContext.Provider value={widgetSprites}>
          <EditorContext.Provider value={editor}>
            <ScriptCanvas
              target={selected}
              canvasRef={canvasRef}
              canvasWrapRef={canvasWrapRef}
              activeDrop={preview?.drop ?? null}
              markerOpcode={drag?.opcode ?? null}
              onPointerDown={startCanvasDrag}
            />
          </EditorContext.Provider>
        </WidgetSpritesContext.Provider>
      </div>
      )}
      {dock ? createPortal(spritePanel, dock) : spritePanel}
      {confirmDelete && selectedSprite ? (
        <SpriteDialog
          sprite={selectedSprite.name}
          onClose={() => setConfirmDelete(false)}
          onConfirm={async () => {
            if (await edit((draft) => deleteSprite(draft, selectedSprite.name))) {
              setSelectedName(targets.find((target) => !target.isStage && target !== selectedSprite)?.name ?? stage?.name ?? null);
            }
            setConfirmDelete(false);
          }}
        />
      ) : null}
      {preview && drag ? (
        <div className="sb-ghost" style={{ left: preview.origin.x, top: preview.origin.y }} aria-hidden="true">
          {drag.kind === "canvas"
            ? selected && <WidgetSpritesContext.Provider value={widgetSprites}><BlockStack target={selected} headId={drag.blockId} /></WidgetSpritesContext.Provider>
            : <PaletteBlock opcode={drag.opcode} spec={drag.spec} />}
        </div>
      ) : null}
    </div>
  );
}

function Palette({ runTarget, widgetSprites, paletteRef, onDragStart, dataControls }: {
  runTarget: ScratchRunTarget;
  widgetSprites: readonly string[] | null;
  paletteRef: React.RefObject<HTMLElement>;
  onDragStart: (spec: NewBlock) => React.PointerEventHandler;
  dataControls?: (opcodes: string[]) => React.ReactNode;
}) {
  const groups = useMemo(() => {
    const byCategory = new Map<string, string[]>();
    for (const opcode of flyoutOpcodes(runTarget)) {
      if (widgetSprites && !widgetCanAuthor(opcode, widgetSprites)) continue;
      const blockCategory = blockDefinition(opcode)?.category ?? "more";
      const category = blockCategory === "argument" ? "procedures" : blockCategory;
      const group = byCategory.get(category) ?? [];
      group.push(opcode);
      byCategory.set(category, group);
    }
    return [...byCategory.entries()].sort(
      (left, right) => orderOf(left[0]) - orderOf(right[0]) || left[0].localeCompare(right[0]),
    );
  }, [runTarget, widgetSprites]);
  const [activeCategory, setActiveCategory] = useState<string | undefined>(groups[0]?.[0]);
  const currentCategory = groups.some(([category]) => category === activeCategory) ? activeCategory : groups[0]?.[0];

  const scrollToCategory = (index: number) => {
    const palette = paletteRef.current;
    const group = palette?.children[index] as HTMLElement | undefined;
    const first = palette?.firstElementChild as HTMLElement | null;
    if (palette && group && first) {
      palette.scrollTop = group.offsetTop - first.offsetTop;
      setActiveCategory(group.dataset.category);
    }
  };

  const syncCategory = (event: React.UIEvent<HTMLElement>) => {
    const palette = event.currentTarget;
    const first = palette.firstElementChild as HTMLElement;
    for (let group = palette.lastElementChild as HTMLElement | null; group; group = group.previousElementSibling as HTMLElement | null) {
      if (group.offsetTop <= first.offsetTop + palette.scrollTop + 1) {
        setActiveCategory(group.dataset.category);
        break;
      }
    }
  };

  return (
    <>
      <nav className="sb-categories" aria-label="Block categories">
        {groups.map(([category], index) => (
          <button
            type="button"
            key={category}
            className="sb-category"
            aria-current={category === currentCategory ? "true" : undefined}
            onClick={() => scrollToCategory(index)}
          >
            <span className="sb-category__swatch" style={{ backgroundColor: categoryColour(category).primary }} aria-hidden="true" />
            {categoryName(category)}
          </button>
        ))}
      </nav>
      <aside ref={paletteRef} className="sb-palette" aria-label="Blocks the device runs" onScroll={syncCategory}>
        {groups.map(([category, opcodes]) => (
          <section className="sb-group" key={category} data-category={category}>
            <h2 className="sb-group__title">{categoryName(category)}</h2>
            {category === "data" ? dataControls?.(opcodes) : (
              <div className="sb-group__blocks">
                {opcodes.map((opcode) => {
                  const spec = paletteBlockSpec(opcode, undefined, widgetSprites ?? undefined);
                  return (
                    <div className="sb-palette__drag" key={opcode} onPointerDown={onDragStart(spec)}>
                      <PaletteBlock opcode={opcode} spec={spec} />
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        ))}
      </aside>
    </>
  );
}

function orderOf(category: string): number {
  const index = CATEGORY_ORDER.indexOf(category);
  return index === -1 ? CATEGORY_ORDER.length : index;
}

function ScriptCanvas({
  target,
  canvasRef,
  canvasWrapRef,
  activeDrop,
  markerOpcode,
  onPointerDown,
}: {
  target: ScratchTarget | null;
  canvasRef: React.MutableRefObject<HTMLDivElement | null>;
  canvasWrapRef: React.MutableRefObject<HTMLElement | null>;
  activeDrop: string | null;
  markerOpcode: string | null;
  onPointerDown: React.PointerEventHandler<HTMLElement>;
}) {
  const widget = useContext(WidgetSpritesContext) !== null;
  const scripts = useMemo(() => (target ? scriptsOf(target) : []), [target]);
  const notices = useMemo(() => {
    const reasons = new Set<string>();
    if (target) {
      for (const block of Object.values(target.blocks)) {
        const notice = scriptBlockNotice(target, block, widget);
        if (notice) reasons.add(notice.reason);
      }
    }
    return [...reasons].join(" ");
  }, [target, widget]);
  const legendId = useId();
  const bounds = useMemo(() => {
    const right = scripts.reduce((widest, script) => Math.max(widest, script.x + 460), 800);
    const bottom = scripts.reduce((deepest, script) => Math.max(deepest, script.y + 400), 600);
    return { width: right, height: bottom };
  }, [scripts]);

  if (!target) return <main className="sb-canvas-wrap sb-editor--message">No sprites in this project.</main>;

  return (
    <div className="sb-script-pane">
      {notices ? <p id={legendId} className="sb-noop-legend" tabIndex={widget ? 0 : undefined}>{notices}</p> : null}
      <main
        ref={canvasWrapRef}
        className="sb-canvas-wrap"
        aria-label={`Scripts for ${target.name}`}
        aria-describedby={notices ? legendId : undefined}
        onPointerDown={onPointerDown}
      >
        <div className="sb-canvas" ref={canvasRef} style={{ width: bounds.width, height: bounds.height }}>
          {scripts.map((script) => (
            <div className="sb-script" key={script.id} style={{ left: script.x, top: script.y }}>
              <BlockStack
                target={target}
                headId={script.id}
                activeDrop={activeDrop}
                markerOpcode={markerOpcode}
              />
            </div>
          ))}
          {scripts.length === 0 ? (
            <p className="sb-canvas__empty">This {target.isStage ? "stage" : "sprite"} has no scripts.</p>
          ) : null}
        </div>
      </main>
    </div>
  );
}
