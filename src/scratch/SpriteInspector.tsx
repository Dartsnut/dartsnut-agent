import { useId, useState } from "react";
import { ROTATION_STYLES, type SpriteProperties } from "./spriteProperties";
import "./spriteInspector.css";

const numericFields = [
  { key: "x", label: "X" },
  { key: "y", label: "Y" },
  { key: "size", label: "Size (%)" },
  { key: "direction", label: "Direction (°)" },
] as const;

const rotationLabels = ["All around", "Left–right", "Don't rotate"];

export function SpriteInspector({ properties, disabled, onEdit }: {
  properties: SpriteProperties;
  disabled: boolean;
  onEdit: (key: keyof SpriteProperties, value: string | boolean) => Promise<boolean | null>;
}) {
  return (
    <fieldset className="sb-inspector" data-scratch-inspector disabled={disabled}>
      <legend className="sr-only">Sprite properties</legend>
      {numericFields.map(({ key, label }) => (
        <NumericField key={key} label={label} value={properties[key]} nonnegative={key === "size"} onEdit={(value) => onEdit(key, value)} />
      ))}
      <label className="sb-inspector__rotation">
        Rotation style
        <select value={properties.rotationStyle} onChange={(event) => onEdit("rotationStyle", event.currentTarget.value)}>
          {ROTATION_STYLES.map((style, index) => <option key={style} value={style}>{rotationLabels[index]}</option>)}
        </select>
      </label>
      <label className="sb-inspector__visible">
        <input type="checkbox" checked={properties.visible} onChange={(event) => onEdit("visible", event.currentTarget.checked)} />
        Visible
      </label>
    </fieldset>
  );
}

function NumericField({ label, value, nonnegative, onEdit }: {
  label: string;
  value: number;
  nonnegative: boolean;
  onEdit: (text: string) => Promise<boolean | null>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const fieldId = useId();
  const errorId = `${fieldId}-error`;
  const commit = async (text: string) => {
    if (draft === null) return;
    if (await onEdit(text) === null) {
      setInvalid(true);
    } else {
      setDraft(null);
      setInvalid(false);
    }
  };
  return (
    <div className="sb-inspector__number">
      <label htmlFor={fieldId}>{label}</label>
      <input
        id={fieldId}
        type="text"
        inputMode="decimal"
        value={draft ?? String(value)}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
        onChange={(event) => { setDraft(event.currentTarget.value); setInvalid(false); }}
        onBlur={(event) => commit(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") {
            event.preventDefault();
            commit(event.currentTarget.value);
          } else if (event.key === "Escape") {
            event.preventDefault();
            setDraft(null);
            setInvalid(false);
          }
        }}
      />
      {invalid ? <span id={errorId} className="sb-inspector__error" role="alert">{nonnegative ? "Use 0 or more." : "Enter a number."}</span> : null}
    </div>
  );
}
