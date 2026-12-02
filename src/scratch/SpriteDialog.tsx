import { useId, useLayoutEffect, useRef } from "react";

export function SpriteDialog({ sprite, onConfirm, onClose }: {
  sprite: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const messageId = useId();

  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);

  return (
    <dialog ref={dialog} className="sb-dialog sb-sprite-dialog" onClose={onClose} aria-labelledby={titleId} aria-describedby={messageId}>
      <form onSubmit={(event) => {
        event.preventDefault();
        dialog.current?.close();
        onConfirm();
      }}>
        <h2 id={titleId} className="sb-dialog__title">Delete {sprite}?</h2>
        <p id={messageId}>The sprite and its scripts will be removed from this project.</p>
        <div className="sb-dialog__actions">
          <button type="button" className="sb-dialog__cancel" onClick={() => dialog.current?.close()}>Cancel</button>
          <button type="submit" className="sb-dialog__confirm">Delete sprite</button>
        </div>
      </form>
    </dialog>
  );
}
