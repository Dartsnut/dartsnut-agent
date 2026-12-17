import { Brush, Circle, Eraser, Minus, MousePointer2, PaintBucket, Spline, Square } from "lucide-react";
import type { VectorStyle, VectorTool } from "./vectorGeometry";

export type VectorMode = VectorTool | "select" | "reshape";

const tools = [
  ["select", "Select objects", MousePointer2], ["reshape", "Reshape", Spline],
  ["brush", "Brush", Brush], ["eraser", "Eraser", Eraser], ["fill", "Fill", PaintBucket],
  ["line", "Line", Minus], ["rectangle", "Rectangle", Square], ["ellipse", "Ellipse", Circle],
] as const;

export function VectorTools({ tool, style, onTool, onStyle, disabled }: {
  tool: VectorMode;
  style: VectorStyle;
  onTool: (tool: VectorMode) => void;
  onStyle: (style: Partial<VectorStyle>) => void;
  disabled: boolean;
}) {
  const size = tool === "brush" ? "brushSize" : tool === "eraser" ? "eraserSize" : "strokeWidth";
  const sizeLabel = tool === "brush" ? "Brush size" : tool === "eraser" ? "Eraser size" : "Stroke width";
  const colour = (channel: "fill" | "stroke", label: string) => <label className="sb-vector-tools__style">
    {label}
    <input type="color" aria-label={`${label} colour`} disabled={disabled} value={style[channel] === "none" ? "#000000" : style[channel]} onChange={(event) => onStyle({ [channel]: event.currentTarget.value })} />
    <input type="checkbox" aria-label={`No ${label.toLowerCase()}`} title={`No ${label.toLowerCase()}`} disabled={disabled} checked={style[channel] === "none"} onChange={(event) => onStyle({ [channel]: event.currentTarget.checked ? "none" : "#000000" })} />
    <span>None</span>
  </label>;

  return <div className="sb-vector-tools">
    <div role="group" aria-label="Vector tools" className="sb-vector-tools__group">
      {tools.map(([id, label, Icon]) => <button key={id} type="button" className="sb-art__button" aria-pressed={tool === id} aria-label={label} title={label} disabled={disabled} onClick={() => onTool(id)}>
        <Icon size={16} aria-hidden />
      </button>)}
    </div>
    {tool !== "select" && tool !== "reshape" ? <div role="group" aria-label="Vector tool style" className="sb-vector-tools__group">
      {tool !== "eraser" && tool !== "line" ? colour("fill", "Fill") : null}
      {tool === "line" || tool === "rectangle" || tool === "ellipse" ? colour("stroke", "Outline") : null}
      {tool !== "fill" ? <label className="sb-vector-tools__style">
        {sizeLabel}
        <input aria-label={sizeLabel} type="number" min={size === "strokeWidth" ? 0 : 1} max={128} step={1} value={style[size]} disabled={disabled} onChange={(event) => {
          const next = event.currentTarget.valueAsNumber;
          if (Number.isFinite(next)) onStyle({ [size]: Math.max(size === "strokeWidth" ? 0 : 1, Math.min(128, next)) });
        }} />
      </label> : null}
    </div> : null}
  </div>;
}
