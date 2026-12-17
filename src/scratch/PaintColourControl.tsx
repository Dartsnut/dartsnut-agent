import { Ban, ChevronDown, Pipette, Plus, Repeat2, Trash2 } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { alphaInk, byteHex, cssInk, inkPreview, solidInk, splitInk, type GradientKind, type PaintInk } from "./paintInk";
import "./paintColour.css";

const kinds: readonly ["solid" | GradientKind, string][] = [
  ["solid", "Solid"], ["horizontal", "Horizontal gradient"], ["vertical", "Vertical gradient"], ["radial", "Radial gradient"],
];

function hsv(ink: string) {
  const { colour } = splitInk(ink);
  const [r, g, b] = [1, 3, 5].map((index) => parseInt(colour.slice(index, index + 2), 16) / 255 || 0);
  const v = Math.max(r, g, b), delta = v - Math.min(r, g, b);
  const h = !delta ? 0 : v === r ? (g - b) / delta : v === g ? 2 + (b - r) / delta : 4 + (r - g) / delta;
  return [Math.round((h * 60 + 360) % 360), v ? Math.round(delta * 100 / v) : 0, Math.round(v * 100)];
}

function hexFromHsv([h, s, v]: number[]) {
  const channel = (n: number) => {
    const k = (n + h / 60) % 6;
    return byteHex(Math.round(2.55 * v * (1 - s / 100 * Math.max(0, Math.min(k, 4 - k, 1)))));
  };
  return `#${channel(5)}${channel(3)}${channel(1)}`;
}

function Field({ name, value, type, min, max, step, commit }: {
  name: string; value: string | number; type?: "number"; min?: number; max?: number; step?: number;
  commit: (value: string) => boolean;
}) {
  return <label className="sb-ink__field">{name}
    <input key={value} aria-label={name} type={type ?? "text"} min={min} max={max} step={step} defaultValue={value}
      onBlur={(event) => {
        const input = event.currentTarget;
        if (input.value !== String(value) && (!input.value || !commit(input.value))) input.value = String(value);
      }} onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
      }} />
  </label>;
}

export function PaintColourControl({ label, ink, disabled, gradients = true, onChange, onSample }: {
  label: string;
  /** Null represents mixed or non-editable imported paints. */
  ink: PaintInk | null;
  disabled?: boolean;
  gradients?: boolean;
  onChange: (ink: PaintInk) => void;
  onSample: (accept: (colour: string) => void) => void;
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [popup, setPopup] = useState<{ left: number; top: number }>();
  const [stop, setStop] = useState(0);
  const [slider, setSlider] = useState<number[]>();
  const [hsvSeed, setHsvSeed] = useState<{ rgb: string; values: number[] }>();
  const gradient = typeof ink === "object" && ink;
  const index = gradient ? Math.min(stop, gradient.stops.length - 1) : 0;
  const colour = gradient ? gradient.stops[index].colour : typeof ink === "string" ? ink : "#000000";
  const { colour: rgb, alpha } = splitInk(colour);
  const colourAlpha = rgb === "none" ? 1 : alpha;
  const values = slider ?? (hsvSeed?.rgb === rgb ? hsvSeed.values : hsv(colour));
  const preview = (value: PaintInk) => ({ "--ink-preview": inkPreview(value) }) as CSSProperties;

  useLayoutEffect(() => {
    const picker = panel.current;
    if (!popup || !picker) return;
    picker.querySelector<HTMLElement>("input[type='text']")?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || picker.contains(target) || trigger.current?.contains(target)) return;
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && picker.contains(focused)) focused.blur();
      setPopup(undefined);
      if (event.button === 0 && target.closest("[data-paint-area]")) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const focused = document.activeElement;
      if (focused instanceof HTMLInputElement && focused.type !== "range" && picker.contains(focused)) focused.value = focused.defaultValue;
      setSlider(undefined);
      trigger.current?.focus();
      setPopup(undefined);
      event.preventDefault();
      event.stopPropagation();
    };
    const resize = () => setPopup(undefined);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", resize);
    };
  }, [popup]);

  function withColour(next: string): PaintInk {
    return gradient ? { ...gradient, stops: gradient.stops.map((entry, i) => i === index ? { ...entry, colour: next } : entry) } : next;
  }
  function choose(kind: "solid" | GradientKind) {
    setStop(0);
    if (kind === "solid") onChange(colour);
    else if (gradient) onChange({ ...gradient, kind });
    else {
      const first = ink ? solidInk(ink) : "#000000";
      onChange({ kind, stops: [{ offset: 0, colour: first }, { offset: 1, colour: first === "#ffffff" ? "#000000" : "#ffffff" }] });
    }
  }
  function position(next: string) {
    if (!gradient || !Number.isFinite(Number(next))) return false;
    const offset = Math.max(0, Math.min(1, Number(next) / 100));
    const updated = { offset, colour };
    const stops = gradient.stops.map((entry, i) => i === index ? updated : entry).sort((a, b) => a.offset - b.offset);
    setStop(stops.indexOf(updated));
    onChange({ ...gradient, stops });
    return true;
  }
  function finishSlider() {
    if (!slider) return;
    setSlider(undefined);
    const rgb = hexFromHsv(slider);
    setHsvSeed({ rgb, values: slider });
    onChange(withColour(alphaInk(rgb, colourAlpha)));
  }
  const modeButton = (kind: typeof kinds[number][0], name: string): ReactNode => {
    const sample = kind === "solid" ? "#825bdd" : { kind, stops: [{ offset: 0, colour: "#825bdd" }, { offset: 1, colour: "#f2eaff" }] };
    return <button key={kind} type="button" className="sb-art__button sb-ink__mode" aria-label={name} title={name}
      aria-pressed={ink !== null && (gradient ? gradient.kind : "solid") === kind} onClick={() => choose(kind)}>
      <span className="sb-ink__chip" style={preview(sample)} aria-hidden />
    </button>;
  };

  return <div className="sb-ink">
    <button ref={trigger} type="button" className="sb-art__button sb-ink__trigger" aria-label={`Edit ${label} colour`} aria-haspopup="dialog"
      aria-controls={popup ? id : undefined} aria-expanded={Boolean(popup)} disabled={disabled} onClick={(event) => {
        if (popup) { setPopup(undefined); return; }
        const box = event.currentTarget.getBoundingClientRect();
        setPopup({ left: Math.max(8, Math.min(box.left, window.innerWidth - 296)), top: Math.min(box.bottom + 5, Math.max(8, window.innerHeight - 370)) });
      }}>
      <span>{label}</span><span className="sb-ink__chip" style={ink !== null ? preview(ink) : undefined} aria-hidden>{ink === null ? "—" : ink === "none" ? <Ban size={13} /> : null}</span>
      <ChevronDown size={12} aria-hidden />
    </button>
    {popup && createPortal(<div id={id} ref={panel} className="sb-ink__picker" role="dialog" aria-label={`${label} colour`}
      style={{ left: popup.left, top: popup.top, maxHeight: `calc(100vh - ${popup.top + 8}px)` }}>
      {gradients && <div className="sb-ink__row" role="group" aria-label="Colour style">{kinds.map(([kind, name]) => modeButton(kind, name))}</div>}
      {gradient && <>
        <div className="sb-ink__ramp sb-ink__chip" style={preview({ ...gradient, kind: "horizontal" })} aria-hidden />
        <div className="sb-ink__row sb-ink__stops" role="group" aria-label="Gradient stops">
          {gradient.stops.map(({ colour: value }, i) => <button key={i} type="button" className="sb-art__button" aria-pressed={i === index}
            aria-label={`Stop ${i + 1}`} onClick={() => { setSlider(undefined); setStop(i); }}>
            <span className="sb-ink__chip" style={preview(value)} aria-hidden />{i + 1}
          </button>)}
        </div>
        <div className="sb-ink__row">
          <Field name="Stop position %" type="number" value={Number((gradient.stops[index].offset * 100).toFixed(2))} min={0} max={100} step={0.1} commit={position} />
          <button type="button" className="sb-art__button" aria-label="Add gradient stop" title="Add stop" onClick={() => {
            const other = index === gradient.stops.length - 1 ? index - 1 : index + 1;
            const at = Math.max(index, other), offset = (gradient.stops[index].offset + gradient.stops[other].offset) / 2;
            const stops = gradient.stops.slice(); stops.splice(at, 0, { offset, colour });
            setStop(at); onChange({ ...gradient, stops });
          }}><Plus size={15} aria-hidden /></button>
          <button type="button" className="sb-art__button" aria-label="Remove gradient stop" title="Remove stop" disabled={gradient.stops.length <= 2}
            onClick={() => { setStop(Math.max(0, index - 1)); onChange({ ...gradient, stops: gradient.stops.filter((_, i) => i !== index) }); }}><Trash2 size={15} aria-hidden /></button>
          <button type="button" className="sb-art__button" aria-label="Reverse gradient stops" title="Reverse stops" onClick={() => {
            setStop(gradient.stops.length - index - 1);
            onChange({ ...gradient, stops: gradient.stops.slice().reverse().map(({ offset, colour: value }) => ({ offset: 1 - offset, colour: value })) });
          }}><Repeat2 size={15} aria-hidden /></button>
        </div>
      </>}
      <div className="sb-ink__channels">
        {["Hue", "Saturation", "Brightness"].map((name, i) => <label key={name}>{name} <output>{values[i]}{i === 0 ? "°" : "%"}</output>
          <input type="range" min={0} max={i === 0 ? 359 : 100} value={values[i]} aria-label={name}
            style={{ "--ink-track": i === 0 ? "linear-gradient(to right,red,yellow,lime,cyan,blue,magenta,red)"
              : i === 1 ? `linear-gradient(to right, ${hexFromHsv([values[0], 0, values[2]])}, ${hexFromHsv([values[0], 100, values[2]])})`
              : `linear-gradient(to right, #000, ${hexFromHsv([values[0], values[1], 100])})` } as CSSProperties}
            onChange={(event) => { const next = values.slice(); next[i] = event.currentTarget.valueAsNumber; setSlider(next); }}
            onPointerUp={finishSlider} onKeyUp={finishSlider} onPointerCancel={() => setSlider(undefined)} />
        </label>)}
      </div>
      <div className="sb-ink__row">
        <Field name="Hex colour" value={rgb === "none" ? "" : rgb} commit={(value) => {
          const hex = `#${value.trim().replace(/^#/, "").toLowerCase()}`;
          if (!/^#[\da-f]{6}(?:[\da-f]{2})?$/.test(hex)) return false;
          onChange(withColour(hex.length === 9 ? hex : alphaInk(hex, colourAlpha)));
          return true;
        }} />
        <Field name="Opacity %" type="number" value={Number((alpha * 100).toFixed(2))} min={0} max={100} step={1} commit={(value) => {
          const amount = Number(value);
          if (!Number.isFinite(amount)) return false;
          onChange(withColour(alphaInk(rgb === "none" ? "#000000" : rgb, amount / 100)));
          return true;
        }} />
      </div>
      <div className="sb-ink__row">
        <button type="button" className="sb-art__button" aria-pressed={colour === "none"} onClick={() => onChange(withColour("none"))}><Ban size={15} aria-hidden /> No colour</button>
        <button type="button" className="sb-art__button" aria-label="Eyedropper" onClick={() => {
          setPopup(undefined); onSample((sample) => onChange(withColour(sample)));
        }}><Pipette size={15} aria-hidden /> Eyedropper</button>
        <span className="sb-ink__chip" style={preview(slider ? alphaInk(hexFromHsv(values), colourAlpha) : cssInk(colour))} aria-hidden />
      </div>
    </div>, document.body)}
  </div>;
}
