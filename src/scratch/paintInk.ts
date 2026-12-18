export type GradientKind = "horizontal" | "vertical" | "radial";
export type PaintStop = Readonly<{ offset: number; colour: string }>;
export type PaintGradient = Readonly<{ kind: GradientKind; stops: readonly PaintStop[] }>;
export type PaintInk = string | PaintGradient;
export type PaintBounds = Readonly<{ x: number; y: number; width: number; height: number }>;

export const byteHex = (value: number) => value.toString(16).padStart(2, "0");

export function pixelInk([r, g, b, a]: ArrayLike<number> & Iterable<number>): string {
  return a ? `#${byteHex(r)}${byteHex(g)}${byteHex(b)}${a === 255 ? "" : byteHex(a)}` : "none";
}

/** SVG colour and opacity are separate so the saved values work in SVG renderers too. */
export function splitInk(ink: string): { colour: string; alpha: number } {
  if (ink === "none" || ink === "transparent") return { colour: "none", alpha: 0 };
  if (/^#[\da-f]{8}$/i.test(ink)) return { colour: ink.slice(0, 7), alpha: parseInt(ink.slice(7), 16) / 255 };
  return { colour: ink, alpha: 1 };
}

export function alphaInk(colour: string, alpha: number): string {
  return alpha === 1 ? colour : `${colour}${byteHex(Math.round(Math.min(1, Math.max(0, alpha)) * 255))}`;
}

export const cssInk = (colour: string) => colour === "none" ? "transparent" : colour;
export const inkVisible = (ink: PaintInk): boolean => typeof ink === "string" ? splitInk(ink).alpha > 0 : ink.stops.some(({ colour }) => splitInk(colour).alpha > 0);
export const solidInk = (ink: PaintInk): string => typeof ink === "string" ? ink : ink.stops[0].colour;

export function inkPreview(ink: PaintInk): string {
  if (typeof ink === "string") return `linear-gradient(${cssInk(ink)}, ${cssInk(ink)})`;
  const stops = ink.stops.map(({ colour, offset }) => `${cssInk(colour)} ${offset * 100}%`).join(", ");
  return ink.kind === "radial" ? `radial-gradient(circle, ${stops})` : `linear-gradient(to ${ink.kind === "horizontal" ? "right" : "bottom"}, ${stops})`;
}

export function hsv(ink: string) {
  const { colour } = splitInk(ink);
  const [r, g, b] = [1, 3, 5].map((index) => parseInt(colour.slice(index, index + 2), 16) / 255 || 0);
  const v = Math.max(r, g, b), delta = v - Math.min(r, g, b);
  const h = !delta ? 0 : v === r ? (g - b) / delta : v === g ? 2 + (b - r) / delta : 4 + (r - g) / delta;
  return [Math.round((h * 60 + 360) % 360), v ? Math.round(delta * 100 / v) : 0, Math.round(v * 100)];
}

export function hexFromHsv([h, s, v]: number[]) {
  const channel = (n: number) => {
    const k = (n + h / 60) % 6;
    return byteHex(Math.round(2.55 * v * (1 - s / 100 * Math.max(0, Math.min(k, 4 - k, 1)))));
  };
  return `#${channel(5)}${channel(3)}${channel(1)}`;
}

export function gradientGeometry(kind: GradientKind, { x, y, width, height }: PaintBounds): { cx: number; cy: number; r: number } | { x1: number; y1: number; x2: number; y2: number } {
  if (kind === "radial") return { cx: x + width / 2, cy: y + height / 2, r: Math.max(width, height, 1) / 2 } as const;
  if (kind === "horizontal") return { x1: x, y1: y, x2: x + (width || 1), y2: y } as const;
  return { x1: x, y1: y, x2: x, y2: y + (height || 1) } as const;
}
