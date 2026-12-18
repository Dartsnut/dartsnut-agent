import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { outlinePaintText, paintFamilies, type PaintFamily, type TextOutline, type TextStyle } from "./paintFonts";
import { appearanceIdentity, type ScratchAppearance } from "./appearance";
import "./paintText.css";

type PaintTextDraft<T> = { at: T; text: string };
export type PaintTextAccept<T> = (draft: PaintTextDraft<T>, style: TextStyle, layout: () => Promise<TextOutline | null>) => boolean | Promise<boolean>;
type PaintTextState<T> = {
  draft?: PaintTextDraft<T>;
  style: TextStyle;
  outline?: TextOutline | null;
  error?: string;
  composing: boolean;
  applying: boolean;
  setStyle: (style: TextStyle) => void;
  setComposing: (value: boolean) => void;
  open: (at: T, text?: string, style?: TextStyle) => void;
  close: () => void;
  change: (text: string) => void;
  retry: () => void;
  apply: (accept: PaintTextAccept<T>) => Promise<boolean>;
};
const initialTextStyle: TextStyle = { family: "Sans Serif", size: 18 };
const drafts = new WeakMap<object, { member: string | null; draft: PaintTextDraft<unknown>; style: TextStyle }>();

export function usePaintText<T>(appearance: ScratchAppearance, enabled: boolean): PaintTextState<T> {
  const key = appearanceIdentity(appearance);
  const member = appearance.memberName;
  const [style, setCurrentStyle] = useState(initialTextStyle);
  const [draft, setDraft] = useState<PaintTextDraft<T>>();
  const [composing, setComposing] = useState(false);
  const [result, setResult] = useState<{ draft: PaintTextDraft<T>; style: TextStyle; outline?: TextOutline | null; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  const [applying, setApplying] = useState(false);
  const active = enabled ? draft : undefined;
  const accepted = useRef(false);
  const task = useRef<{ draft: PaintTextDraft<T>; style: TextStyle; outline: Promise<TextOutline | null> }>();
  useLayoutEffect(() => {
    const saved = drafts.get(key);
    setDraft(saved?.member === member ? saved.draft as PaintTextDraft<T> : undefined);
    if (saved?.member === member) setCurrentStyle(saved.style);
    setComposing(false);
  }, [key, member]);
  function layoutFor(next: PaintTextDraft<T>) {
    if (task.current?.draft !== next || task.current.style !== style) {
      task.current = { draft: next, style, outline: outlinePaintText(next.text, style) };
    }
    return task.current.outline;
  }
  useEffect(() => {
    if (!active || composing) return;
    let current = true;
    void layoutFor(active).then(
      (outline) => { if (current) setResult({ draft: active, style, outline }); },
      (error: unknown) => { if (current) setResult({ draft: active, style, error: error instanceof Error ? error.message : String(error) }); },
    );
    return () => { current = false; };
  }, [active, style, composing, attempt]);
  const layout = result?.draft === active && result?.style === style ? result : undefined;
  function stash(next: PaintTextDraft<T>, nextStyle: TextStyle) {
    drafts.set(key, { member, draft: next, style: nextStyle });
    setDraft(next);
  }
  return {
    style, composing, setComposing, applying, draft: active,
    setStyle(next) {
      setCurrentStyle(next);
      if (active) drafts.set(key, { member, draft: active, style: next });
    },
    outline: layout?.outline, error: layout?.error,
    open(at: T, text = "", settings?: TextStyle) {
      if (settings) setCurrentStyle(settings);
      setComposing(false);
      stash({ at, text }, settings ?? style);
    },
    close() { drafts.delete(key); setComposing(false); setDraft(undefined); },
    change(text: string) { if (active) stash({ ...active, text }, style); },
    retry() { task.current = undefined; setResult(undefined); setAttempt((n) => n + 1); },
    async apply(accept) {
      if (!active || composing || accepted.current) return false;
      accepted.current = true;
      setApplying(true);
      try {
        // The accepted operation reserves history before font layout, even if this pane unmounts.
        if (!await accept(active, style, async () => {
          try { return await layoutFor(active); }
          catch (cause) {
            if (task.current?.draft === active) task.current = undefined;
            throw cause;
          }
        })) return false;
        if (drafts.get(key)?.draft === active) drafts.delete(key);
        setDraft((current) => current === active ? undefined : current);
        return true;
      } finally {
        accepted.current = false;
        setApplying(false);
      }
    },
  };
}

export function PaintTextControls<T>({ text, disabled, accept, focusCanvas }: {
  text: PaintTextState<T>;
  disabled: boolean;
  accept: PaintTextAccept<T>;
  focusCanvas: () => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const anchor = text.draft?.at;
  useLayoutEffect(() => { if (anchor) input.current?.focus({ preventScroll: true }); }, [anchor]);
  function cancel() {
    text.close();
    focusCanvas();
  }
  async function apply() {
    if (!disabled && await text.apply(accept)) focusCanvas();
  }
  return <div className="sb-paint-text" role="group" aria-label="Text style" onKeyDown={(event) => event.stopPropagation()}>
    <label>Font <select aria-label="Font" value={text.style.family} disabled={disabled} onChange={(event) => text.setStyle({ ...text.style, family: event.currentTarget.value as PaintFamily })}>
      {paintFamilies.map((family) => <option key={family}>{family}</option>)}
    </select></label>
    <label>Text size <input aria-label="Text size" type="number" min="1" max="128" step="1" value={text.style.size} disabled={disabled} onChange={(event) => {
      const size = event.currentTarget.valueAsNumber;
      if (Number.isFinite(size)) text.setStyle({ ...text.style, size: Math.max(1, Math.min(128, Math.round(size))) });
    }} /> px</label>
    {text.draft ? <div className="sb-paint-text__draft">
      <textarea ref={input} aria-label="Artwork text" rows={2} maxLength={1024} value={text.draft.text} disabled={disabled} spellCheck={false}
        onChange={(event) => text.change(event.currentTarget.value)}
        onCompositionStart={() => text.setComposing(true)}
        onCompositionEnd={(event) => { text.change(event.currentTarget.value); text.setComposing(false); }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (text.composing || event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") { event.preventDefault(); cancel(); }
          else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); apply(); }
        }} />
      <button className="sb-art__button" type="button" disabled={disabled || text.composing || !!text.error} onClick={apply}>Apply text</button>
      <button className="sb-art__button" type="button" disabled={text.applying} onClick={cancel}>Cancel text</button>
      {text.error ? <span role="alert">{text.error} <button className="sb-art__button" type="button" onClick={text.retry}>Retry fonts</button></span>
        : text.outline?.missing ? <span role="status">No bundled glyph for {text.outline.missing}.</span>
        : text.outline === undefined && text.draft.text.trim() && !text.composing ? <span role="status">Laying out text…</span> : null}
    </div> : <span className="sb-paint-text__hint">Click the artwork to place text, or press Enter on the canvas.</span>}
  </div>;
}