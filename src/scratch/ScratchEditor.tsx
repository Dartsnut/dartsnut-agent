import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { BlockStack, CATEGORY_ORDER, type BlockEditor, EditorContext, PaletteBlock, categoryName } from "./BlockView";
import { applyDrop } from "./drop";
import { MOUTH_INDENT } from "./blockShape";
import { canConnectValue, type Connection, nearestConnection } from "./snap";
import {
  type NewBlock,
  type ScratchManifest,
  deleteBlock,
  deleteBlockChain,
  attachExistingBlock,
  detachBlock,
  insertReporterIntoInput,
  moveTopLevel,
  renameParameter,
  serialize,
  setField,
  setInputValue,
} from "./edit";
import { blockDefinition, paletteOpcodes, valueConnectionKind } from "./vocabulary";
import { type ScratchJsonResult, type ScratchTarget, orderedTargets, readProject, scriptsOf } from "./project";

type LoadState =
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "ready"; fileName: string; manifest: ScratchManifest };

type SaveResult = { ok: boolean; reason?: string; message?: string };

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

/**
 * Every connection the canvas is offering, in the layout as it stands.
 *
 * Read once when a drag starts, before any gap exists: scratch-blocks measures
 * the blocks' model positions and draws the gap over them, and measuring the
 * drawn layout instead would feed the gap back into what it is measuring.
 */
function connectionsIn(root: Element | null): Connection[] {
  if (!root) return [];
  const found: Connection[] = [];
  for (const element of root.querySelectorAll<HTMLElement>("[data-drop]")) {
    const key = element.dataset.drop;
    if (!key) continue;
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

/** A reporter or boolean can fill a value slot; statement blocks cannot. */
function canAttachValue(opcode: string, target: Connection["valueKind"]): boolean {
  const shape = blockDefinition(opcode)?.shape;
  return target !== undefined && shape !== undefined && canConnectValue(shape, target);
}

/** A hat has no notch above it and a reporter is not a statement: neither hangs off a stack. */
function canAttach(opcode: string): boolean {
  return blockDefinition(opcode)?.shape === "stack";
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
  reloadProject,
  onDraggingChange,
}: {
  readProject: () => Promise<ScratchJsonResult>;
  saveProject?: (payload: { projectJson: string; fileName?: string }) => Promise<SaveResult>;
  /**
   * Restart the running project so the flag runs what was just saved.
   *
   * The engine read the archive at launch and never looks again, so without
   * this a save changes the file and nothing the user can see: pressing the
   * flag replays the script they just replaced.
   */
  reloadProject?: () => Promise<unknown>;
  /** Told when a palette drag starts and settles, so the run controls can wait. */
  onDraggingChange?: (dragging: boolean) => void;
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
        setState({ status: "ready", fileName: result.identity.fileName, manifest: result.project as ScratchManifest });
      })
      .catch((error: unknown) => {
        if (!cancelled) setState({ status: "failed", message: error instanceof Error ? error.message : String(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [load]);

  if (state.status === "loading") return <div className="sb-editor--message">Loading the project…</div>;
  if (state.status === "failed") return <div className="sb-editor--message">{state.message}</div>;
  return (
    <ScratchEditorView
      fileName={state.fileName}
      manifest={state.manifest}
      saveProject={saveProject}
      reloadProject={reloadProject}
      onDraggingChange={onDraggingChange}
    />
  );
}

interface Drag {
  opcode: string;
  x: number;
  y: number;
  drop: string | null;
}

interface ScriptMove {
  blockId: string;
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
  drop: string | null;
}
/** The loaded project: sprite list, palette and script canvas. */
export function ScratchEditorView({
  fileName,
  manifest,
  saveProject,
  reloadProject,
  onDraggingChange,
}: {
  fileName: string;
  manifest: ScratchManifest;
  saveProject?: (payload: { projectJson: string; fileName?: string }) => Promise<SaveResult>;
  onDraggingChange?: (dragging: boolean) => void;
  reloadProject?: () => Promise<unknown>;
}) {
  // Edits mutate the manifest in place, so a revision counter is what tells the
  // view the project it draws has changed.
  const [revision, setRevision] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState<"idle" | "saving" | "failed">("idle");
  const [saveMessage, setSaveMessage] = useState("");
  /**
   * What the bar says once a save is over.
   *
   * The button's own "Saving…" lasts about as long as the write, which on a
   * small project is a frame: the outcome has to outlive the work, or a save
   * that succeeded looks exactly like a click that did nothing.
   */
  const [note, setNote] = useState("Edits stay in the app until you save");
  const [drag, setDrag] = useState<Drag | null>(null);
  const [scriptMove, setScriptMove] = useState<ScriptMove | null>(null);
  const dragOpcode = useRef<string | null>(null);
  const dragConnections = useRef<Connection[]>([]);
  const paletteRef = useRef<HTMLElement | null>(null);
  const canvasWrapRef = useRef<HTMLElement | null>(null);
  const scriptMoveRef = useRef<ScriptMove | null>(null);
  const pointerRef = useRef({ x: 0, y: 0 });
  const canvasRef = useRef<HTMLDivElement | null>(null);

  const targets = useMemo(() => orderedTargets(readProject(manifest)), [manifest, revision]);
  const [selectedName, setSelectedName] = useState<string | null>(
    targets.find((target) => !target.isStage)?.name ?? targets[0]?.name ?? null,
  );
  const selected = targets.find((target) => target.name === selectedName) ?? targets[0] ?? null;

  const edit = useCallback((change: () => void) => {
    change();
    setDirty(true);
    setSaving("idle");
    setRevision((value) => value + 1);
  }, []);

  const editor = useMemo<BlockEditor>(
    () => ({
      setInput: (blockId, inputName, text) => {
        if (selected) edit(() => setInputValue(manifest, selected.name, blockId, inputName, text));
      },
      setField: (blockId, fieldName, value) => {
        if (selected) edit(() => setField(manifest, selected.name, blockId, fieldName, value));
      },
      renameParameter: (proccode, index, name) => {
        // A custom block is callable from any sprite, so this one walks every
        // target rather than the selected one.
        edit(() => renameParameter(manifest, proccode, index, name));
      },
      remove: (blockId) => {
        if (selected) edit(() => deleteBlock(manifest, selected.name, blockId));
      },
    }),
    [manifest, selected, edit],
  );

  const dragging = drag !== null || scriptMove !== null;
  useEffect(() => {
    onDraggingChange?.(dragging);
  }, [dragging, onDraggingChange]);
  // A drag cannot outlive the surface it started on, so an unmount settles it.
  useEffect(() => () => onDraggingChange?.(false), [onDraggingChange]);
  useEffect(() => {
    if ((!drag && !scriptMove) || !selected) return;
    const refresh = () => {
      dragConnections.current = connectionsIn(canvasRef.current);
      const opcode = scriptMoveRef.current ? selected.blocks[scriptMoveRef.current.blockId]?.opcode : dragOpcode.current;
      if (!opcode) return;
      const value = blockDefinition(opcode)?.shape === "reporter" || blockDefinition(opcode)?.shape === "boolean";
      const connections = dragConnections.current.filter((connection) => value ? canAttachValue(opcode, connection.valueKind) : connection.valueKind === undefined);
      const nextDrop = nearestConnection(connections, { x: pointerRef.current.x + PROBE_OFFSET.x, y: pointerRef.current.y })?.key ?? null;
      if (scriptMoveRef.current) {
        scriptMoveRef.current = { ...scriptMoveRef.current, drop: nextDrop };
        setScriptMove((current) => current ? { ...current, drop: nextDrop } : current);
      } else {
        setDrag((current) => current ? { ...current, drop: nextDrop } : current);
      }
    };
    const wrap = canvasWrapRef.current;
    wrap?.addEventListener("scroll", refresh, { passive: true });
    window.addEventListener("resize", refresh);
    return () => {
      wrap?.removeEventListener("scroll", refresh);
      window.removeEventListener("resize", refresh);
    };
  }, [drag, scriptMove, selected]);

  useEffect(() => {
    if (!drag || !selected) return;
    const snapTo = (x: number, y: number): string | null => {
      const opcode = dragOpcode.current;
      if (!opcode) return null;
      const value = blockDefinition(opcode)?.shape === "reporter" || blockDefinition(opcode)?.shape === "boolean";
      if (!value && !canAttach(opcode)) return null;
      const connections = dragConnections.current.filter((connection) =>
        value ? canAttachValue(opcode, connection.valueKind) : connection.valueKind === undefined,
      );
      const connection = nearestConnection(connections, {
        x: x + PROBE_OFFSET.x,
        y: y + PROBE_OFFSET.y,
      });
      return connection?.key ?? null;
    };
    const place = (x: number, y: number) => {
      const rect = canvasRef.current?.getBoundingClientRect();
      const at = rect
        ? { x: Math.round(x - rect.left - GHOST_OFFSET.x), y: Math.round(y - rect.top - GHOST_OFFSET.y) }
        : { x: 24, y: 24 };
      const spec: NewBlock = { opcode: dragOpcode.current ?? "" };
      if (!spec.opcode) return;
      edit(() => {
        const drop = snapTo(x, y);
        if (drop?.startsWith("input:")) {
          const [, blockId, inputName] = drop.split(":");
          insertReporterIntoInput(manifest, selected.name, blockId, inputName, spec);
        } else {
          applyDrop(manifest, selected.name, spec, drop, at);
        }
      });
    };
    const move = (event: PointerEvent) => {
      setDrag((current) =>
        current ? { ...current, x: event.clientX, y: event.clientY, drop: snapTo(event.clientX, event.clientY) } : current,
      );
    };
    const up = (event: PointerEvent) => {
      place(event.clientX, event.clientY);
      dragOpcode.current = null;
      setDrag(null);
    };
    const cancel = () => {
      dragOpcode.current = null;
      setDrag(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
    };
  }, [dragging, selected, manifest, edit]);
  useEffect(() => {
    if (!scriptMove || !selected) return;
    const snapTo = (x: number, y: number): string | null => {
      const opcode = selected.blocks[scriptMove.blockId]?.opcode;
      if (!opcode) return null;
      const value = blockDefinition(opcode)?.shape === "reporter" || blockDefinition(opcode)?.shape === "boolean";
      const connections = dragConnections.current.filter((connection) =>
        value ? canAttachValue(opcode, connection.valueKind) : connection.valueKind === undefined,
      );
      return nearestConnection(connections, { x: x + PROBE_OFFSET.x, y: y + PROBE_OFFSET.y })?.key ?? null;
    };
    const move = (event: PointerEvent) => {
      pointerRef.current = { x: event.clientX, y: event.clientY };
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;
      setScriptMove((current) => {
        if (!current) return current;
        const next = {
          ...current,
          x: Math.max(0, Math.round(event.clientX - rect.left - current.offsetX)),
          y: Math.max(0, Math.round(event.clientY - rect.top - current.offsetY)),
          drop: snapTo(event.clientX, event.clientY),
        };
        scriptMoveRef.current = next;
        return next;
      });
    };
    const finish = (event: PointerEvent) => {
      const current = scriptMoveRef.current;
      const palette = paletteRef.current?.getBoundingClientRect();
      const overPalette = Boolean(palette && event.clientX >= palette.left && event.clientX <= palette.right && event.clientY >= palette.top && event.clientY <= palette.bottom);
      if (current) edit(() => {
        if (overPalette) {
          deleteBlockChain(manifest, selected.name, current.blockId);
        } else {
          detachBlock(manifest, selected.name, current.blockId);
          const drop = current.drop;
          const destination = drop?.startsWith("after:")
            ? { kind: "after" as const, blockId: drop.slice(6) }
            : drop?.startsWith("mouth:")
              ? (() => { const [, blockId, inputName] = drop.split(":"); return { kind: "mouth" as const, blockId, inputName }; })()
              : drop?.startsWith("input:")
                ? (() => { const [, blockId, inputName] = drop.split(":"); return { kind: "input" as const, blockId, inputName }; })()
                : { kind: "topLevel" as const, x: current.x, y: current.y };
          attachExistingBlock(manifest, selected.name, current.blockId, destination);
        }
      });
      scriptMoveRef.current = null;
      setScriptMove(null);
    };
    const cancel = () => {
      scriptMoveRef.current = null;
      setScriptMove(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish, { once: true });
    window.addEventListener("pointercancel", cancel, { once: true });
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
    };
  }, [scriptMove, selected, manifest, edit]);


  const startDrag = (opcode: string) => (event: React.PointerEvent) => {
    event.preventDefault();
    pointerRef.current = { x: event.clientX, y: event.clientY };
    dragOpcode.current = opcode;
    dragConnections.current = connectionsIn(canvasRef.current);
    setDrag({ opcode, x: event.clientX, y: event.clientY, drop: null });
  };

  const startScriptMove = (blockId: string) => (event: React.PointerEvent) => {
    if ((event.target as HTMLElement).closest("button, input, select, .sb-input-drop, .sb-mouth")) return;
    const block = selected?.blocks[blockId];
    const canvas = canvasRef.current;
    if (!selected || !block || !canvas || block.shadow) return;
    const rect = canvas.getBoundingClientRect();
    const x = block.x ?? 24;
    const y = block.y ?? 24;
    pointerRef.current = { x: event.clientX, y: event.clientY };
    const next = { blockId, x, y, offsetX: event.clientX - rect.left - x, offsetY: event.clientY - rect.top - y, drop: null };
    event.preventDefault();
    dragConnections.current = connectionsIn(canvas);
    scriptMoveRef.current = next;
    setScriptMove(next);
  };
  const save = async () => {
    if (!saveProject) return;
    setSaving("saving");
    setNote("Saving…");
    let result: SaveResult;
    try {
      result = await saveProject({ projectJson: serialize(manifest), fileName });
    } catch (error: unknown) {
      setSaving("failed");
      setNote("");
      setSaveMessage(error instanceof Error ? error.message : String(error));
      return;
    }
    if (!result.ok) {
      setSaving("failed");
      setNote("");
      setSaveMessage(result.message ?? result.reason ?? "the save was refused");
      return;
    }
    setDirty(false);
    setSaving("idle");
    setSaveMessage("");
    // The engine read the archive at launch and never looks again, so the run
    // has to be restarted or the flag replays the script that was just
    // replaced. The save is finished once the file is written, so the restart
    // reports its own outcome rather than holding the button.
    if (!reloadProject) {
      setNote("Saved");
      return;
    }
    setNote("Saved · restarting the project…");
    try {
      const reply = await reloadProject();
      const refused = typeof reply === "object" && reply !== null && (reply as { ok?: unknown }).ok === false;
      setNote(
        refused
          ? "Saved · no emulator is running, so there is nothing to restart"
          : "Saved · the project restarted from the file",
      );
    } catch (error: unknown) {
      const why = error instanceof Error ? error.message : String(error);
      setNote(`Saved, but the project did not restart: ${why}`);
    }
  };

  return (
    <div className={`sb-editor${dragging ? " sb-editor--dragging" : ""}`}>
      <header className="sb-editor__bar">
        <span className="sb-editor__file">{fileName}</span>
        {saveMessage ? <span className="sb-editor__save-error">{saveMessage}</span> : null}
        {saveProject ? (
          <button
            type="button"
            className="sb-editor__save"
            onClick={save}
            disabled={!dirty || saving === "saving"}
            title={dirty ? "Write the project to the .sb3 and restart the run" : "No unsaved edits"}
          >
            {saving === "saving" ? "Saving…" : dirty ? "Save" : "Saved"}
          </button>
        ) : null}
        <span className="sb-editor__note" role="status" aria-live="polite">
          {dirty ? "Unsaved edits" : note}
        </span>
      </header>
      <div className="sb-editor__body">
        <aside className="sb-sprites" aria-label="Sprites">
          {targets.map((target) => (
            <button
              key={target.name}
              type="button"
              className={`sb-sprite${target.name === selected?.name ? " sb-sprite--active" : ""}`}
              onClick={() => setSelectedName(target.name)}
            >
              {target.isStage ? "Stage" : target.name}
            </button>
          ))}
        </aside>
        <Palette ref={paletteRef} onDragStart={startDrag} />
        <EditorContext.Provider value={editor}>
          <ScriptCanvas
            target={selected}
            canvasRef={canvasRef}
            canvasWrapRef={canvasWrapRef}
            activeDrop={scriptMove?.drop ?? drag?.drop ?? null}
            markerOpcode={scriptMove ? selected?.blocks[scriptMove.blockId]?.opcode ?? null : drag?.opcode ?? null}
            onBlockPointerDown={selected ? startScriptMove : undefined}
            moving={scriptMove}
          />
        </EditorContext.Provider>
      </div>
      {drag ? (
        <div className="sb-ghost" style={{ left: drag.x + 12, top: drag.y + 12 }} aria-hidden="true">
          <PaletteBlock opcode={drag.opcode} />
        </div>
      ) : null}
    </div>
  );
}

const Palette = forwardRef<HTMLElement, { onDragStart: (opcode: string) => (event: React.PointerEvent) => void }>(function Palette({ onDragStart }, ref) {
  const groups = useMemo(() => {
    const byCategory = new Map<string, string[]>();
    for (const opcode of paletteOpcodes()) {
      const category = blockDefinition(opcode)?.category ?? "more";
      const group = byCategory.get(category) ?? [];
      group.push(opcode);
      byCategory.set(category, group);
    }
    return [...byCategory.entries()].sort(
      (left, right) => orderOf(left[0]) - orderOf(right[0]) || left[0].localeCompare(right[0]),
    );
  }, []);

  return (
    <aside ref={ref} className="sb-palette" aria-label="Blocks the device runs">
      {groups.map(([category, opcodes]) => (
        <section className="sb-group" key={category}>
          <h2 className="sb-group__title">{categoryName(category)}</h2>
          <div className="sb-group__blocks">
            {opcodes.map((opcode) => (
              <div className="sb-palette__drag" key={opcode} onPointerDown={onDragStart(opcode)}>
                <PaletteBlock opcode={opcode} />
              </div>
            ))}
          </div>
        </section>
      ))}
    </aside>
  );
});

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
  onBlockPointerDown,
  moving,
}: {
  target: ScratchTarget | null;
  canvasRef: React.MutableRefObject<HTMLDivElement | null>;
  canvasWrapRef: React.MutableRefObject<HTMLElement | null>;
  activeDrop: string | null;
  markerOpcode: string | null;
  onBlockPointerDown?: (blockId: string) => (event: React.PointerEvent) => void;
  moving: ScriptMove | null;
}) {
  const scripts = useMemo(() => (target ? scriptsOf(target) : []), [target]);
  const bounds = useMemo(() => {
    const right = scripts.reduce((widest, script) => Math.max(widest, script.x + 460), 800);
    const bottom = scripts.reduce((deepest, script) => Math.max(deepest, script.y + 400), 600);
    return { width: right, height: bottom };
  }, [scripts]);

  if (!target) return <main className="sb-canvas-wrap sb-editor--message">No sprites in this project.</main>;

  return (
    <main ref={canvasWrapRef} className="sb-canvas-wrap" aria-label={`Scripts for ${target.name}`}>
      <div className="sb-canvas" ref={canvasRef} style={{ width: bounds.width, height: bounds.height }}>
        {scripts.map((script) => (
          <div
            className={`sb-script${moving?.blockId === script.id ? " sb-script--moving" : ""}`}
            key={script.id}
            style={{ left: moving?.blockId === script.id ? moving.x : script.x, top: moving?.blockId === script.id ? moving.y : script.y }}
          >
            <BlockStack
              target={target}
              headId={script.id}
              activeDrop={activeDrop}
              markerOpcode={markerOpcode}
              onBlockPointerDown={onBlockPointerDown}
            />
          </div>
        ))}
        {scripts.length === 0 ? (
          <p className="sb-canvas__empty">This {target.isStage ? "stage" : "sprite"} has no scripts.</p>
        ) : null}
      </div>
    </main>
  );
}
