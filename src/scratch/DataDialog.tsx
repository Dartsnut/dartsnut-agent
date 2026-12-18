import { type FormEvent, useEffect, useRef, useState } from "react";

import type { ScratchDataKind } from "./data";

/**
 * Scratch's "New variable" / "New list" prompt.
 *
 * A modal rather than an inline form: the name is the only decision, and
 * Scratch asks it over the workspace so the flyout never has to grow a form
 * between two blocks. Scope is a choice only when the sprite can own one.
 */
export function DataDialog({
  kind,
  targetName,
  stageName,
  onCancel,
  onCreate,
}: {
  kind: ScratchDataKind;
  targetName: string;
  stageName?: string;
  onCancel: () => void;
  onCreate: (owner: string, name: string) => string | null | Promise<string | null>;
}) {
  const [name, setName] = useState("");
  const [local, setLocal] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const scoped = stageName !== undefined && stageName !== targetName;

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Enter a name.");
      inputRef.current?.focus();
      return;
    }
    const owner = scoped && local ? targetName : stageName ?? targetName;
    if (!await onCreate(owner, trimmed)) {
      setError(`A ${kind} named “${trimmed}” is already in scope.`);
      inputRef.current?.select();
    }
  };

  return (
    <div
      className="sb-dialog-overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <form
        className={`sb-dialog sb-dialog--data sb-dialog--${kind}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="sb-data-dialog-title"
        onSubmit={submit}
      >
        <h2 id="sb-data-dialog-title" className="sb-dialog__title">
          New {kind}
        </h2>
        <label className="sb-dialog__label">
          {kind === "variable" ? "Variable name" : "List name"}
          <input
            ref={inputRef}
            className="sb-dialog__input"
            name="name"
            value={name}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setName(event.target.value);
              setError("");
            }}
          />
        </label>
        {scoped ? (
          <fieldset className="sb-dialog__scope">
            <legend>Scope</legend>
            <label className={`sb-dialog__option${local ? "" : " sb-dialog__option--on"}`}>
              <input type="radio" name="scope" checked={!local} onChange={() => setLocal(false)} />
              <span>
                <strong>For all sprites</strong>
                <small>Every sprite can read and change it</small>
              </span>
            </label>
            <label className={`sb-dialog__option${local ? " sb-dialog__option--on" : ""}`}>
              <input type="radio" name="scope" checked={local} onChange={() => setLocal(true)} />
              <span>
                <strong>For {targetName} only</strong>
                <small>Only this sprite can see it</small>
              </span>
            </label>
          </fieldset>
        ) : null}
        {error ? <p className="sb-dialog__error" role="alert">{error}</p> : null}
        <div className="sb-dialog__actions">
          <button type="button" className="sb-dialog__cancel" onClick={onCancel}>Cancel</button>
          <button type="submit" className="sb-dialog__confirm">Create</button>
        </div>
      </form>
    </div>
  );
}
