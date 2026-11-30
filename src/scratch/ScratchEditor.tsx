import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { BlockStack, CATEGORY_ORDER, type BlockEditor, EditorContext, PaletteBlock, categoryName } from "./BlockView";
import { applyDrop } from "./drop";
import { type NewBlock, type ScratchManifest, deleteBlock, serialize, setField, setInputValue } from "./edit";
import { type ScratchJsonResult, type ScratchTarget, orderedTargets, readProject, scriptsOf } from "./project";
import { blockDefinition, paletteOpcodes } from "./vocabulary";

type LoadState =
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "ready"; fileName: string; manifest: ScratchManifest };

type SaveResult = { ok: boolean; reason?: string; message?: string };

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
  onDraggingChange,
}: {
  readProject: () => Promise<ScratchJsonResult>;
  saveProject?: (payload: { projectJson: string; fileName?: string }) => Promise<SaveResult>;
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

/** The loaded project: sprite list, palette and script canvas. */
export function ScratchEditorView({
  fileName,
  manifest,
  saveProject,
  onDraggingChange,
}: {
  fileName: string;
  manifest: ScratchManifest;
  saveProject?: (payload: { projectJson: string; fileName?: string }) => Promise<SaveResult>;
  onDraggingChange?: (dragging: boolean) => void;
}) {
  // Edits mutate the manifest in place, so a revision counter is what tells the
  // view the project it draws has changed.
  const [revision, setRevision] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState<"idle" | "saving" | "failed">("idle");
  const [saveMessage, setSaveMessage] = useState("");
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragOpcode = useRef<string | null>(null);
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
      remove: (blockId) => {
        if (selected) edit(() => deleteBlock(manifest, selected.name, blockId));
      },
    }),
    [manifest, selected, edit],
  );

  const dragging = drag !== null;
  useEffect(() => {
    onDraggingChange?.(dragging);
  }, [dragging, onDraggingChange]);
  // A drag cannot outlive the surface it started on, so an unmount settles it.
  useEffect(() => () => onDraggingChange?.(false), [onDraggingChange]);

  useEffect(() => {
    if (!dragging || !selected) return;
    const dropAt = (x: number, y: number): string | null => {
      const element = document.elementFromPoint(x, y);
      const holder = element instanceof Element ? element.closest<HTMLElement>("[data-drop]") : null;
      return holder?.dataset.drop ?? null;
    };
    const place = (x: number, y: number) => {
      const rect = canvasRef.current?.getBoundingClientRect();
      const at = rect ? { x: Math.round(x - rect.left - 12), y: Math.round(y - rect.top - 6) } : { x: 24, y: 24 };
      const spec: NewBlock = { opcode: dragOpcode.current ?? "" };
      if (!spec.opcode) return;
      edit(() => {
        applyDrop(manifest, selected.name, spec, dropAt(x, y), at);
      });
    };
    const move = (event: PointerEvent) => {
      setDrag((current) => (current ? { ...current, x: event.clientX, y: event.clientY, drop: dropAt(event.clientX, event.clientY) } : current));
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

  const startDrag = (opcode: string) => (event: React.PointerEvent) => {
    event.preventDefault();
    dragOpcode.current = opcode;
    setDrag({ opcode, x: event.clientX, y: event.clientY, drop: null });
  };

  const save = async () => {
    if (!saveProject) return;
    setSaving("saving");
    try {
      const result = await saveProject({ projectJson: serialize(manifest), fileName });
      if (result.ok) {
        setDirty(false);
        setSaving("idle");
        setSaveMessage("");
      } else {
        setSaving("failed");
        setSaveMessage(result.message ?? result.reason ?? "the save was refused");
      }
    } catch (error: unknown) {
      setSaving("failed");
      setSaveMessage(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div className={`sb-editor${dragging ? " sb-editor--dragging" : ""}`}>
      <header className="sb-editor__bar">
        <span className="sb-editor__file">{fileName}</span>
        {saveMessage ? <span className="sb-editor__save-error">{saveMessage}</span> : null}
        {saveProject ? (
          <button type="button" className="sb-editor__save" onClick={save} disabled={!dirty || saving === "saving"}>
            {saving === "saving" ? "Saving…" : dirty ? "Save" : "Saved"}
          </button>
        ) : null}
        <span className="sb-editor__note">Edits stay in the app until you save</span>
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
        <Palette onDragStart={startDrag} />
        <EditorContext.Provider value={editor}>
          <ScriptCanvas target={selected} canvasRef={canvasRef} activeDrop={drag?.drop ?? null} />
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

function Palette({ onDragStart }: { onDragStart: (opcode: string) => (event: React.PointerEvent) => void }) {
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
    <aside className="sb-palette" aria-label="Blocks the device runs">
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
}

function orderOf(category: string): number {
  const index = CATEGORY_ORDER.indexOf(category);
  return index === -1 ? CATEGORY_ORDER.length : index;
}

function ScriptCanvas({
  target,
  canvasRef,
  activeDrop,
}: {
  target: ScratchTarget | null;
  canvasRef: React.MutableRefObject<HTMLDivElement | null>;
  activeDrop: string | null;
}) {
  const scripts = useMemo(() => (target ? scriptsOf(target) : []), [target]);
  const bounds = useMemo(() => {
    const right = scripts.reduce((widest, script) => Math.max(widest, script.x + 460), 800);
    const bottom = scripts.reduce((deepest, script) => Math.max(deepest, script.y + 400), 600);
    return { width: right, height: bottom };
  }, [scripts]);

  if (!target) return <main className="sb-canvas-wrap sb-editor--message">No sprites in this project.</main>;

  return (
    <main className="sb-canvas-wrap" aria-label={`Scripts for ${target.name}`}>
      <div className="sb-canvas" ref={canvasRef} style={{ width: bounds.width, height: bounds.height }}>
        {scripts.map((script) => (
          <div className="sb-script" key={script.id} style={{ left: script.x, top: script.y }}>
            <BlockStack target={target} headId={script.id} activeDrop={activeDrop} />
          </div>
        ))}
        {scripts.length === 0 ? (
          <p className="sb-canvas__empty">This {target.isStage ? "stage" : "sprite"} has no scripts.</p>
        ) : null}
      </div>
    </main>
  );
}
