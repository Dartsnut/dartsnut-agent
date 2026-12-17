import { ChevronLeft, ChevronRight, Copy, Download, FileUp, Plus, Star, Trash2, Upload } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from "react";
import { ArtworkThumbnail, ArtworkViewport, type ArtworkSize, type ArtworkSurface } from "./ArtworkViewport";
import type { AppearanceChange, ScratchAppearance } from "./appearance";
import type { ScratchArtwork } from "./artwork";
import { readLocalScratchFile } from "./assetImport";
import { exportAppearance, type ExportScratchArtwork } from "./artworkExchange";
import "./artwork.css";

const DEFAULT_ARTBOARD: ArtworkSize = { width: 128, height: 160 };

export function ArtworkPane({ targetName, isStage, entries, active, artwork, onChange, otherSprites, importSprite, saveArtwork, disabled, artboard = DEFAULT_ARTBOARD, renderArtwork }: {
  targetName: string;
  isStage: boolean;
  entries: readonly ScratchAppearance[];
  active?: ScratchAppearance;
  artwork: ScratchArtwork | null;
  onChange: (entry: ScratchAppearance, change: AppearanceChange) => Promise<string | false>;
  otherSprites: readonly string[];
  importSprite?: (file: File) => Promise<void>;
  saveArtwork?: ExportScratchArtwork;
  disabled: boolean;
  artboard?: ArtworkSize;
  renderArtwork?: (surface: ArtworkSurface) => ReactNode;
}) {
  const [selection, setSelection] = useState<{ index: number; name: string; authoredId?: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [destination, setDestination] = useState("");
  const artworkInput = useRef<HTMLInputElement>(null);
  const spriteInput = useRef<HTMLInputElement>(null);
  const options = useRef<HTMLDivElement>(null);
  const focusSelection = useRef(false);
  const nameInputId = useId();
  const kind = isStage ? "backdrop" : "costume";
  const label = isStage ? "Backdrops" : "Costumes";
  const index = selection ? entries.findIndex(({ index, name, authoredId }) =>
    selection.authoredId ? authoredId === selection.authoredId : index === selection.index && name === selection.name) : -1;
  const selected = entries[index] ?? (selection && entries.find(({ name }) => name === selection.name)) ?? active;
  const position = selected ? entries.indexOf(selected) : -1;
  const exportFormat = selected?.memberName?.toLowerCase().endsWith(".svg") ? "SVG" : "PNG";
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

  async function change(action: AppearanceChange) {
    if (!selected || disabled) return;
    setError(undefined);
    setNotice(undefined);
    const result = await onChange(selected, action);
    if (result === false) return;
    if (action.type === "copy") {
      setNotice(`Copied ${result} to ${action.targetName}.`);
    } else {
      focusSelection.current = action.type === "rename" || action.type === "delete";
      setSelection({ index: selected.index, name: result,
        authoredId: action.type === "rename" || action.type === "move" || action.type === "activate" ? selected.authoredId : undefined });
    }
  }

  async function run(action: string, operation: () => Promise<void>) {
    if (busy || disabled) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await operation();
    } catch (cause: unknown) {
      setError(`Could not ${action}. ${cause instanceof Error ? cause.message : String(cause)}`);
    } finally {
      setBusy(false);
    }
  }

  function browseAppended(name: string | false) {
    if (name === false) throw new Error(`The selected ${isStage ? "stage" : "sprite"} changed before the operation finished.`);
    focusSelection.current = true;
    setSelection({ index: -1, name });
  }

  function createBlank() {
    if (!artwork) return;
    const { width, height } = artboard;
    void run(`create ${kind}`, async () => browseAppended(await artwork.append(targetName, {
      fileName: `${isStage ? "Backdrop" : "Costume"}.svg`,
      bytes: () => new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"/>`),
      placement: { bitmapResolution: 1, rotationCenterX: width / 2, rotationCenterY: height / 2 },
    })));
  }

  function pickFile(event: ChangeEvent<HTMLInputElement>, kind: "artwork" | "sprite") {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    if (kind === "artwork" && artwork) {
      void run("upload artwork", async () => browseAppended(await artwork.append(targetName, {
        fileName: file.name,
        bytes: () => readLocalScratchFile(file),
      })));
    } else if (kind === "sprite" && importSprite) {
      void run("import sprite", () => importSprite(file));
    }
  }

  return (
    <div className="sb-art">
      <section className="sb-art__rail" aria-label={`${targetName} ${label.toLowerCase()}`}>
        <header className="sb-art__rail-header">
          <strong>{label}</strong>
          <div className="sb-art__commands" role="group" aria-label="Add local artwork">
            <button type="button" className="sb-art__button" title={`New ${kind}`} aria-label={`New ${kind}`} disabled={!artwork || busy || disabled} onClick={createBlank}><Plus size={15} aria-hidden /></button>
            <button type="button" className="sb-art__button" title={`Upload ${kind}`} aria-label={`Upload ${kind}`} disabled={!artwork || busy || disabled} onClick={() => artworkInput.current?.click()}><Upload size={15} aria-hidden /></button>
            <input ref={artworkInput} hidden type="file" accept=".svg,.png,.jpg,.jpeg,.gif,.bmp" aria-label={`Choose ${kind} file`} onChange={(event) => pickFile(event, "artwork")} />
            {importSprite ? <>
              <button type="button" className="sb-art__button" title="Import sprite (.sprite3)" aria-label="Import sprite (.sprite3)" disabled={busy || disabled} onClick={() => spriteInput.current?.click()}><FileUp size={15} aria-hidden /></button>
              <input ref={spriteInput} hidden type="file" accept=".sprite3" aria-label="Choose sprite bundle" onChange={(event) => pickFile(event, "sprite")} />
            </> : null}
          </div>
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
            <button type="button" className="sb-art__button" title={`Export ${exportFormat}`} aria-label={`Export ${exportFormat}`} disabled={!selected.memberName || !artwork || !saveArtwork || busy || disabled} onClick={() => {
              if (artwork && saveArtwork) void run(`export ${kind}`, async () => {
                if ((await exportAppearance(artwork, selected, saveArtwork)).saved) setNotice(`Exported ${selected.name} as ${exportFormat}.`);
              });
            }}><Download size={15} aria-hidden /></button>
            <button type="button" className="sb-art__button" title={entries.length === 1 ? `Keep at least one ${kind}` : "Delete"} aria-label={`Delete ${kind}`} disabled={disabled || entries.length === 1} onClick={() => change({ type: "delete" })}><Trash2 size={15} aria-hidden /></button>
          </div>
          {!isStage && otherSprites.length > 0 ? <div className="sb-art__copy">
            <select aria-label="Copy costume to sprite" disabled={disabled || !selected.memberName} value={destination} onChange={(event) => setDestination(event.target.value)}>
              <option value="">Copy to sprite…</option>
              {otherSprites.map((name) => <option key={name}>{name}</option>)}
            </select>
            <button type="button" className="sb-art__button" title="Copy costume to selected sprite" aria-label="Copy costume to selected sprite" disabled={disabled || !selected.memberName || !otherSprites.includes(destination)} onClick={() => change({ type: "copy", targetName: destination })}><Copy size={15} aria-hidden /></button>
          </div> : null}
        </div> : null}
        {error ? <p className="sb-targets__error" role="alert">{error}</p> : null}
        {busy || notice ? <p className="sb-art__exchange-status" role="status">{busy ? "Working…" : notice}</p> : null}
      </section>
      <ArtworkViewport artwork={artwork} appearance={selected} artboard={artboard} renderArtwork={renderArtwork} />
    </div>
  );
}
