import { useId, useLayoutEffect, useRef, useState } from "react";

export function SpriteDialog({ mode, sprite, onApply, onClose }: {
  mode: "rename" | "delete";
  sprite: string;
  onApply: (name: string) => boolean;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const messageId = useId();
  const [name, setName] = useState(sprite);
  const errorId = useId();
  const [invalid, setInvalid] = useState(false);
  const deleting = mode === "delete";

  useLayoutEffect(() => {
    dialog.current?.showModal();
    if (input.current) {
      input.current.focus();
      input.current.select();
    } else {
      cancel.current?.focus();
    }
  }, []);

  return (
    <dialog ref={dialog} className="sb-dialog sb-sprite-dialog" onClose={onClose} aria-labelledby={titleId} aria-describedby={deleting ? messageId : undefined}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if ((!deleting && name === sprite) || onApply(name.trim())) dialog.current?.close();
        else {
          setInvalid(true);
          input.current?.focus();
        }
      }}>
        <h2 id={titleId} className="sb-dialog__title">{deleting ? `Delete ${sprite}?` : "Rename sprite"}</h2>
        {deleting ? (
          <p id={messageId}>The sprite and its scripts will be removed from this project.</p>
        ) : (
          <label className="sb-dialog__label">
            Sprite name
            <input ref={input} className="sb-dialog__input" value={name} required aria-invalid={invalid} aria-describedby={invalid ? errorId : undefined} onChange={(event) => { setName(event.target.value); setInvalid(false); }} />
          </label>
        )}
        {invalid ? <p id={errorId} className="sb-dialog__error" role="alert">{deleting ? "This sprite is no longer in the project." : "Choose a name that is not blank, reserved, or used by another sprite or the stage."}</p> : null}
        <div className="sb-dialog__actions">
          <button ref={cancel} type="button" className="sb-dialog__cancel" onClick={() => dialog.current?.close()}>Cancel</button>
          <button type="submit" className="sb-dialog__confirm">{deleting ? "Delete sprite" : "Rename sprite"}</button>
        </div>
      </form>
    </dialog>
  );
}
