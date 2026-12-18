import { Brush, Circle, Eraser, Minus, MousePointer2, PaintBucket, Spline, Square, Type } from "lucide-react";
import type { VectorStyle, VectorTool } from "./vectorGeometry";
import { PaintColourControl } from "./PaintColourControl";
import { solidInk, type PaintInk } from "./paintInk";
import type { VectorStylePatch } from "./vectorInk";

export type VectorMode = VectorTool | "select" | "reshape" | "text";

const tools = [
  ["select", "Select objects", MousePointer2], ["reshape", "Reshape", Spline],
  ["brush", "Brush", Brush], ["eraser", "Eraser", Eraser], ["fill", "Fill", PaintBucket],
  ["line", "Line", Minus], ["rectangle", "Rectangle", Square], ["ellipse", "Ellipse", Circle], ["text", "Text", Type],
] as const;

export function VectorTools({ tool, style, onTool, onStyle, onSample, disabled, selectionStyle, onSelectionStyle }: {
  tool: VectorMode;
  style: VectorStyle;
  onTool: (tool: VectorMode) => void;
  onStyle: (style: Partial<VectorStyle>) => void;
  onSample: (accept: (ink: string) => void) => void;
  disabled: boolean;
  selectionStyle?: { fill: PaintInk | null; stroke: PaintInk | null; strokeWidth: number | null };
  onSelectionStyle?: (patch: VectorStylePatch) => void;
}) {
  const mode = tool;
  const shape = mode === "rectangle" || mode === "ellipse";
  const showFill = Boolean(selectionStyle) || shape || mode === "brush" || mode === "fill" || mode === "text";
  const showStroke = Boolean(selectionStyle) || shape || mode === "line";
  const size = mode === "brush" ? "brushSize" : mode === "eraser" ? "eraserSize" : showStroke ? "strokeWidth" : null;
  const sizeLabel = size === "brushSize" ? "Brush size" : size === "eraserSize" ? "Eraser size" : "Stroke width";
  const sizeValue = size === "strokeWidth" && selectionStyle ? selectionStyle.strokeWidth : size ? style[size] : null;
  const toolSize = (value: number) => Math.max(size === "strokeWidth" ? 0 : 1, Math.min(128, Math.round(value)));
  const colour = (channel: "fill" | "stroke", label: string) => <PaintColourControl label={label} gradients={mode !== "brush"}
    ink={selectionStyle ? selectionStyle[channel] : mode === "brush" ? style[channel] : style[channel === "fill" ? "fillInk" : "strokeInk"] ?? style[channel]}
    disabled={disabled} onSample={onSample} onChange={(ink) => {
      onStyle(channel === "fill" ? { fill: solidInk(ink), fillInk: ink } : { stroke: solidInk(ink), strokeInk: ink });
      if (selectionStyle) onSelectionStyle?.({ [channel]: ink });
    }} />;

  return <div className="sb-vector-tools">
    <div role="group" aria-label="Vector tools" className="sb-vector-tools__group">
      {tools.map(([id, label, Icon]) => <button key={id} type="button" className="sb-art__button" aria-pressed={tool === id} aria-label={label} title={label} disabled={disabled} onClick={() => onTool(id)}>
        <Icon size={16} aria-hidden />
      </button>)}
    </div>
    {showFill || showStroke || size ? <div role="group" aria-label="Vector tool style" className="sb-vector-tools__group">
      {showFill ? colour("fill", "Fill") : null}
      {showStroke ? colour("stroke", "Outline") : null}
      {size ? <label className="sb-vector-tools__style">
        {sizeLabel}
        <input key={selectionStyle ? `${size}:${sizeValue}` : size} aria-label={sizeLabel} type="number" min={size === "strokeWidth" ? 0 : 1} max={128} step={1}
          defaultValue={sizeValue ?? ""} placeholder={sizeValue === null ? "Mixed" : undefined} disabled={disabled}
          onChange={(event) => {
            if (selectionStyle) return;
            const next = event.currentTarget.valueAsNumber;
            if (Number.isFinite(next)) onStyle({ [size]: toolSize(next) });
          }}
          onBlur={(event) => {
            const next = event.currentTarget.valueAsNumber;
            if (!Number.isFinite(next)) { event.currentTarget.value = sizeValue === null ? "" : String(sizeValue); return; }
            if (selectionStyle && next === sizeValue) return;
            const value = toolSize(next);
            event.currentTarget.value = String(value);
            if (size === "strokeWidth" && selectionStyle) {
              onStyle({ strokeWidth: value });
              onSelectionStyle?.({ strokeWidth: value });
            }
          }}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }} />
      </label> : null}
    </div> : null}
  </div>;
}
