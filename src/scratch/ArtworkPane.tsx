import { ChevronLeft, ChevronRight, Copy, Plus, Star, Trash2 } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArtworkThumbnail, ArtworkViewport, type ArtworkSize, type ArtworkSurface } from "./ArtworkViewport";
import type { AppearanceChange, ScratchAppearance } from "./appearance";
import type { ScratchArtwork } from "./artwork";
import "./artwork.css";

const DEFAULT_ARTBOARD: ArtworkSize = { width: 128, height: 160 };

export function ArtworkPane({ targetName, isStage, entries, active, artwork, onChange, disabled, artboard = DEFAULT_ARTBOARD, renderArtwork }: {
  targetName: string;
  isStage: boolean;
  entries: readonly ScratchAppearance[];
  active?: ScratchAppearance;
  artwork: ScratchArtwork | null;
  onChange: (entry: ScratchAppearance, change: AppearanceChange) => string | false;
  disabled: boolean;
  artboard?: ArtworkSize;
  renderArtwork?: (surface: ArtworkSurface) => ReactNode;
}) {
  const [selection, setSelection] = useState<{ index: number; name: string }>();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string>();
  const options = useRef<HTMLDivElement>(null);
  const focusSelection = useRef(false);
  const nameInputId = useId();
  const kind = isStage ? "backdrop" : "costume";
  const label = isStage ? "Backdrops" : "Costumes";
  const index = selection ? entries.findIndex(({ index, name }) => index === selection.index && name === selection.name) : -1;
  const selected = entries[index] ?? (selection && entries.find(({ name }) => name === selection.name)) ?? active;
  const position = selected ? entries.indexOf(selected) : -1;
  useLayoutEffect(() => {
    const option = options.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    option?.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (focusSelection.current) option?.focus();
    focusSelection.current = false;
  }, [selected?.index, selected?.name]);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, current: number) {
    const next = event.key === "Home" ? 0 : event.key === "End" ? entries.length - 1
      : event.key === "ArrowLeft" || event.key === "ArrowUp" ? current - 1
      : event.key === "ArrowRight" || event.key === "ArrowDown" ? current + 1 : null;
    if (next === null) return;
    event.preventDefault();
    const candidate = entries[next];
    if (candidate) {
      setSelection({ index: candidate.index, name: candidate.name });
      options.current?.querySelectorAll<HTMLButtonElement>("[role='option']")[next]?.focus();
    }
  }

  function change(action: AppearanceChange) {
    if (!selected || disabled) return;
    setError(undefined);
    const result = onChange(selected, action);
    if (result !== false) {
      focusSelection.current = action.type === "rename" || action.type === "delete";
      setSelection({ index: selected.index, name: result });
    }
  }

  async function createBlank() {
    if (!artwork || creating || disabled) return;
    setCreating(true);
    setError(undefined);
    const { width, height } = artboard;
    try {
      const appended = await artwork.append(targetName, {
        fileName: `${isStage ? "Backdrop" : "Costume"}.svg`,
        bytes: () => new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"/>`),
        placement: { bitmapResolution: 1, rotationCenterX: width / 2, rotationCenterY: height / 2 },
      });
      if (appended !== false) setSelection({ index: -1, name: appended });
    } catch (cause: unknown) {
      setError(`Could not create ${kind}. ${cause instanceof Error ? cause.message : String(cause)}`);
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="sb-art">
      <section className="sb-art__rail" aria-label={`${targetName} ${label.toLowerCase()}`}>
        <header className="sb-art__rail-header">
          <strong>{label}</strong>
          <button type="button" className="sb-art__button" disabled={!artwork || creating || disabled} onClick={() => void createBlank()}>
            <Plus size={14} aria-hidden /> {creating ? "Creating…" : `New ${kind}`}
          </button>
        </header>
        {entries.length ? <div ref={options} className="sb-art__entries" role="listbox" aria-label={label}>
          {entries.map((entry, order) => (
            <button
              key={`${entry.index}:${entry.name}`}
              type="button"
              role="option"
              className="sb-art__entry"
              aria-selected={entry === selected}
              aria-label={entry === active ? `${entry.name} (active)` : entry.name}
              tabIndex={entry === selected ? 0 : -1}
              onClick={() => setSelection({ index: entry.index, name: entry.name })}
              onKeyDown={(event) => navigate(event, order)}
            >
              <ArtworkThumbnail artwork={artwork} appearance={entry} />
              <span className="sb-art__entry-name" title={entry.name}>{entry.name}</span>
              {entry === active ? <span className="sb-art__active">Active</span> : null}
            </button>
          ))}
        </div> : null}
        {selected ? <div className="sb-art__actions">
          <form key={`${selected.index}:${selected.name}`} onSubmit={(event) => {
            event.preventDefault();
            const input = event.currentTarget.elements.namedItem("appearanceName") as HTMLInputElement;
            const name = input.value.trim();
            if (!name) {
              setError(`Enter a name for this ${kind}.`);
              return;
            }
            change({ type: "rename", name });
            input.value = selected.name;
          }}>
            <label htmlFor={nameInputId} className="sr-only">{isStage ? "Backdrop name" : "Costume name"}</label>
            <input id={nameInputId} name="appearanceName" defaultValue={selected.name} required disabled={disabled} onKeyDown={(event) => {
              if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                event.currentTarget.value = selected.name;
                setError(undefined);
              }
            }} />
            <button type="submit" className="sb-art__button" disabled={disabled}>Rename</button>
          </form>
          <div className="sb-art__commands" role="group" aria-label={`${label} actions`}>
            <button type="button" className="sb-art__button" title="Make active" aria-label="Make active" disabled={disabled || active === selected} onClick={() => change({ type: "activate" })}><Star size={15} aria-hidden /></button>
            <button type="button" className="sb-art__button" title="Duplicate" aria-label="Duplicate" disabled={disabled} onClick={() => change({ type: "duplicate" })}><Copy size={15} aria-hidden /></button>
            <button type="button" className="sb-art__button" title="Move earlier" aria-label="Move earlier" disabled={disabled || position === 0} onClick={() => change({ type: "move", by: -1 })}><ChevronLeft size={15} aria-hidden /></button>
            <button type="button" className="sb-art__button" title="Move later" aria-label="Move later" disabled={disabled || position === entries.length - 1} onClick={() => change({ type: "move", by: 1 })}><ChevronRight size={15} aria-hidden /></button>
            <button type="button" className="sb-art__button" title={entries.length === 1 ? `Keep at least one ${kind}` : "Delete"} aria-label={`Delete ${kind}`} disabled={disabled || entries.length === 1} onClick={() => change({ type: "delete" })}><Trash2 size={15} aria-hidden /></button>
          </div>
        </div> : null}
        {error ? <p className="sb-targets__error" role="alert">{error}</p> : null}
      </section>
      <ArtworkViewport artwork={artwork} appearance={selected} renderArtwork={renderArtwork} />
    </div>
  );
}
