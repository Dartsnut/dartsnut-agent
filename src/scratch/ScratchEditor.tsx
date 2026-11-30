import { useEffect, useMemo, useState } from "react";

import { BlockStack, CATEGORY_ORDER, PaletteBlock, categoryName } from "./BlockView";
import { type ScratchJsonResult, type ScratchTarget, orderedTargets, readProject, scriptsOf } from "./project";
import { blockDefinition, paletteOpcodes } from "./vocabulary";

type LoadState =
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "ready"; fileName: string; targets: ScratchTarget[] };

/**
 * The app's own block editor, read-only for now (#37).
 *
 * It draws the project the file holds — every sprite, every stack, every block,
 * including the ones the palette would never offer — and marks what the device
 * does not run (ADR-0006). The palette is the restricted half: only what the
 * engine implements, so the editor cannot author a script that silently no-ops.
 */
export function ScratchEditor({ readProject: load }: { readProject: () => Promise<ScratchJsonResult> }) {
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
        setState({ status: "ready", fileName: result.identity.fileName, targets: orderedTargets(readProject(result.project)) });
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
  return <ScratchEditorView fileName={state.fileName} targets={state.targets} />;
}

/** The loaded project: sprite list, palette and script canvas. */
export function ScratchEditorView({ fileName, targets }: { fileName: string; targets: ScratchTarget[] }) {
  const [selectedName, setSelectedName] = useState<string | null>(targets.find((target) => !target.isStage)?.name ?? targets[0]?.name ?? null);
  const selected = targets.find((target) => target.name === selectedName) ?? targets[0] ?? null;

  return (
    <div className="sb-editor">
      <header className="sb-editor__bar">
        <span className="sb-editor__file">{fileName}</span>
        <span className="sb-editor__note">Read-only — this is the project as the file holds it</span>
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
        <Palette />
        <ScriptCanvas target={selected} />
      </div>
    </div>
  );
}

function Palette() {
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
              <PaletteBlock key={opcode} opcode={opcode} />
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

function ScriptCanvas({ target }: { target: ScratchTarget | null }) {
  const scripts = useMemo(() => (target ? scriptsOf(target) : []), [target]);
  const bounds = useMemo(() => {
    const right = scripts.reduce((widest, script) => Math.max(widest, script.x + 460), 800);
    const bottom = scripts.reduce((deepest, script) => Math.max(deepest, script.y + 400), 600);
    return { width: right, height: bottom };
  }, [scripts]);

  if (!target) return <main className="sb-canvas-wrap sb-editor--message">No sprites in this project.</main>;

  return (
    <main className="sb-canvas-wrap" aria-label={`Scripts for ${target.name}`}>
      <div className="sb-canvas" style={{ width: bounds.width, height: bounds.height }}>
        {scripts.map((script) => (
          <div className="sb-script" key={script.id} style={{ left: script.x, top: script.y }}>
            <BlockStack target={target} headId={script.id} />
          </div>
        ))}
        {scripts.length === 0 ? (
          <p className="sb-canvas__empty">This {target.isStage ? "stage" : "sprite"} has no scripts.</p>
        ) : null}
      </div>
    </main>
  );
}
