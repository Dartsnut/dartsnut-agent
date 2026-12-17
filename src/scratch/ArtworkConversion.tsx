import { ArrowRightLeft } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ScratchArtwork } from "./artwork";
import { convertArtwork } from "./convertArtwork";
import type { ArtworkSurface } from "./ArtworkViewport";
import type { VectorDocument } from "./vectorSvg";

export function ArtworkConversion({ surface, artwork, disabled, vector }: {
  surface: ArtworkSurface;
  artwork: ScratchArtwork;
  disabled: boolean;
  vector?: VectorDocument;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const description = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const toBitmap = surface.source.dataFormat === "svg";
  const label = toBitmap ? "Convert to bitmap" : "Convert to vector";

  async function convert() {
    if (busy || disabled) return;
    setBusy(true);
    setError(undefined);
    try {
      if (await convertArtwork(artwork, surface, vector)) dialog.current?.close();
      else setError("The appearance changed before it could be converted. Close this dialog and try again.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button type="button" className="sb-art__button" aria-haspopup="dialog" disabled={disabled || busy} onClick={() => {
      setError(undefined);
      dialog.current?.showModal();
    }}><ArrowRightLeft size={15} aria-hidden />{label}</button>
    <dialog ref={dialog} className="sb-dialog sb-sprite-dialog" aria-labelledby={title} aria-describedby={description}
      onCancel={(event) => { if (busy) event.preventDefault(); }} onKeyDown={(event) => event.stopPropagation()}>
      <form onSubmit={(event) => { event.preventDefault(); void convert(); }}>
        <h2 className="sb-dialog__title" id={title}>{label}?</h2>
        <p id={description}>{toBitmap
          ? "Turn the editor preview into pixels at one pixel per stage unit. Editable shapes, text, animation and linked images won’t carry over. Undo restores the original SVG."
          : "Place these pixels in the SVG as one movable image. The size and rotation centre stay the same. No paths are traced."}</p>
        {busy && <p role="status">Converting…</p>}
        {error && <p role="alert" className="sb-dialog__error">{error}</p>}
        <div className="sb-dialog__actions">
          <button type="button" autoFocus className="sb-dialog__cancel" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button>
          <button type="submit" className="sb-dialog__confirm" disabled={disabled || busy}>{label}</button>
        </div>
      </form>
    </dialog>
  </>;
}
