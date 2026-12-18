import type { ScratchArtwork } from "./artwork";
import type { ArtworkSurface } from "./ArtworkViewport";
import { cssInk, gradientGeometry, type PaintInk } from "./paintInk";

export type BitmapPoint = Readonly<{ x: number; y: number }>;
export type BitmapBounds = Readonly<BitmapPoint & { width: number; height: number }>;
export type BitmapFrame = Readonly<{
  bounds: BitmapBounds;
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
}>;

export function createBitmapFrame(bounds: BitmapBounds): BitmapFrame {
  const canvas = document.createElement("canvas");
  canvas.width = bounds.width;
  canvas.height = bounds.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("This bitmap is too large to edit.");
  context.imageSmoothingEnabled = false;
  return { canvas, context, bounds };
}

export async function decodeBitmap(surface: ArtworkSurface): Promise<BitmapFrame> {
  if (surface.source.dataFormat === "svg") throw new Error("Convert vector artwork before editing its pixels.");
  const image = new Image();
  image.src = surface.imageUrl;
  await image.decode();
  const frame = createBitmapFrame({ x: 0, y: 0, ...surface.sourceSize });
  frame.context.drawImage(image, 0, 0);
  return frame;
}

export function readBitmapPixel(frame: BitmapFrame, point: BitmapPoint): Uint8ClampedArray {
  return frame.context.getImageData(Math.floor(point.x) - frame.bounds.x, Math.floor(point.y) - frame.bounds.y, 1, 1).data;
}

export async function encodeBitmapPng(frame: BitmapFrame): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) => frame.canvas.toBlob(
    (png) => png ? resolve(png) : reject(new Error("This bitmap could not be encoded.")), "image/png"));
  return new Uint8Array(await blob.arrayBuffer());
}

/** Encode within the shared pending-edit barrier, retaining the stage-space pivot on expansion. */
export function replaceBitmap(artwork: ScratchArtwork, surface: ArtworkSurface, frame: BitmapFrame | (() => Promise<BitmapFrame | null>), onReplaced?: (memberName: string) => void): Promise<boolean> {
  if (surface.source.dataFormat === "svg") return Promise.reject(new Error("Convert vector artwork before editing its pixels."));
  return artwork.replace(surface.appearance, async () => {
    const rendered = typeof frame === "function" ? await frame() : frame;
    if (!rendered) return null;
    const { x, y, width, height } = rendered.bounds;
    const resized = x !== 0 || y !== 0 || width !== surface.sourceSize.width || height !== surface.sourceSize.height;
    return {
      fileName: `${surface.appearance.name}.png`,
      bytes: () => encodeBitmapPng(rendered),
      placement: resized ? {
        bitmapResolution: surface.appearance.bitmapResolution,
        rotationCenterX: surface.rotationCenter.x - x,
        rotationCenterY: surface.rotationCenter.y - y,
      } : undefined,
    };
  }, onReplaced);
}

export function unionBounds(a: BitmapBounds, b: BitmapBounds): BitmapBounds {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

function intersection(a: BitmapBounds, b: BitmapBounds): BitmapBounds | null {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x, height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

export function copyBitmap(source: BitmapFrame, bounds: BitmapBounds, reuse?: BitmapFrame): BitmapFrame {
  const { x, y, width, height } = bounds;
  const previous = reuse?.bounds;
  const frame = reuse && previous?.x === x && previous.y === y && previous.width === width && previous.height === height
    ? reuse : createBitmapFrame(bounds);
  if (frame === reuse) frame.context.clearRect(0, 0, bounds.width, bounds.height);
  frame.context.drawImage(source.canvas, source.bounds.x - bounds.x, source.bounds.y - bounds.y);
  return frame;
}

/** Compare only the region touched, including newly added pixels outside the original source. */
export function bitmapChanged(before: BitmapFrame, after: BitmapFrame, area: BitmapBounds): boolean {
  const changed = intersection(after.bounds, area);
  if (!changed) return false;
  const { x, y, width, height } = changed;
  const pixels = (frame: BitmapFrame) => frame.context.getImageData(x - frame.bounds.x, y - frame.bounds.y, width, height).data;
  const old = pixels(before);
  return pixels(after).some((channel, index) => channel !== old[index]);
}

function rectBetween(a: BitmapPoint, b: BitmapPoint): BitmapBounds {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x) + 1, height: Math.abs(a.y - b.y) + 1 };
}

export function brushBounds(a: BitmapPoint, b: BitmapPoint, size: number): BitmapBounds {
  const box = rectBetween(a, b);
  const radius = Math.floor(size / 2);
  return { x: box.x - radius, y: box.y - radius, width: box.width + size - 1, height: box.height + size - 1 };
}

export function drawStroke(frame: BitmapFrame, a: BitmapPoint, b: BitmapPoint, size: number, colour: string, erase = false) {
  const { context: ctx, bounds } = frame;
  let x = a.x - bounds.x, y = a.y - bounds.y;
  const endX = b.x - bounds.x, endY = b.y - bounds.y;
  const dx = Math.abs(endX - x), dy = -Math.abs(endY - y);
  const stepX = x < endX ? 1 : -1, stepY = y < endY ? 1 : -1;
  let error = dx + dy;
  const origin = Math.floor(size / 2), centre = (size - 1) / 2, radius = size / 2;
  const inset = size > 1 ? Array.from({ length: size }, (_, row) =>
    Math.ceil(centre - Math.sqrt(radius ** 2 - (row - centre) ** 2))) : null;
  ctx.fillStyle = erase ? "#000" : colour;
  if (erase) ctx.globalCompositeOperation = "destination-out";
  for (;;) {
    if (!inset) ctx.fillRect(x, y, 1, 1);
    else for (let row = 0; row < size; row++) {
      ctx.fillRect(x - origin + inset[row], y - origin + row, size - 2 * inset[row], 1);
    }
    if (x === endX && y === endY) break;
    const twice = 2 * error;
    if (twice >= dy) { error += dy; x += stepX; }
    if (twice <= dx) { error += dx; y += stepY; }
  }
  if (erase) ctx.globalCompositeOperation = "source-over";
}

export function lineEnd(start: BitmapPoint, end: BitmapPoint, snap: boolean): BitmapPoint {
  if (!snap) return end;
  const dx = end.x - start.x, dy = end.y - start.y;
  const direction = Math.round(Math.atan2(dy, dx) / (Math.PI / 4));
  if (direction % 4 === 0) return { x: end.x, y: start.y };
  if (direction % 2 === 0) return { x: start.x, y: end.y };
  const diagonal = Math.round((Math.abs(dx) + Math.abs(dy)) / 2);
  return { x: start.x + Math.sign(dx) * diagonal, y: start.y + Math.sign(dy) * diagonal };
}

export function shapeBounds(a: BitmapPoint, b: BitmapPoint, square: boolean, centered: boolean): BitmapBounds {
  if (square) {
    const size = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    b = { x: a.x + (b.x < a.x ? -size : size), y: a.y + (b.y < a.y ? -size : size) };
  }
  return rectBetween(centered ? { x: 2 * a.x - b.x, y: 2 * a.y - b.y } : a, b);
}

export function drawShape(frame: BitmapFrame, shape: "rectangle" | "ellipse", box: BitmapBounds, colour: PaintInk, outline: number) {
  const { context: ctx, bounds } = frame;
  const { width, height } = box, x = box.x - bounds.x, y = box.y - bounds.y;
  ctx.fillStyle = bitmapInk(frame, colour, box);
  if (shape === "rectangle") {
    if (outline === 0 || 2 * outline >= width || 2 * outline >= height) ctx.fillRect(x, y, width, height);
    else {
      ctx.fillRect(x, y, width, outline);
      ctx.fillRect(x, y + height - outline, width, outline);
      ctx.fillRect(x, y + outline, outline, height - 2 * outline);
      ctx.fillRect(x + width - outline, y + outline, outline, height - 2 * outline);
    }
    return;
  }
  const span = (w: number, h: number, row: number) => {
    const radius = w / 2 * Math.sqrt(1 - ((2 * row + 1 - h) / h) ** 2);
    return [Math.ceil((w - 1) / 2 - radius), Math.floor((w - 1) / 2 + radius)] as const;
  };
  for (let row = 0; row < height; row++) {
    const [left, right] = span(width, height, row);
    if (outline > 0 && width > 2 * outline && row >= outline && row < height - outline) {
      const [innerLeft, innerRight] = span(width - 2 * outline, height - 2 * outline, row - outline);
      ctx.fillRect(x + left, y + row, outline + innerLeft - left, 1);
      ctx.fillRect(x + outline + innerRight + 1, y + row, right - outline - innerRight, 1);
    } else ctx.fillRect(x + left, y + row, right - left + 1, 1);
  }
}

/** Gradient coordinates are evaluated in the native source frame, not the zoomed viewport. */
export function bitmapInk(frame: BitmapFrame, ink: PaintInk, box: BitmapBounds, centre?: BitmapPoint): string | CanvasGradient {
  if (typeof ink === "string") return cssInk(ink);
  const { context, bounds } = frame;
  const boxInFrame = { ...box, x: box.x - bounds.x, y: box.y - bounds.y };
  const geometry = gradientGeometry(ink.kind, boxInFrame);
  const gradient = "r" in geometry
    ? context.createRadialGradient(centre ? centre.x - bounds.x + 0.5 : geometry.cx, centre ? centre.y - bounds.y + 0.5 : geometry.cy, 0,
      centre ? centre.x - bounds.x + 0.5 : geometry.cx, centre ? centre.y - bounds.y + 0.5 : geometry.cy, geometry.r)
    : context.createLinearGradient(geometry.x1, geometry.y1, geometry.x2, geometry.y2);
  for (const { offset, colour } of ink.stops) gradient.addColorStop(offset, cssInk(colour));
  return gradient;
}

/** Colour a coverage mask once so overlapping stamps never compound the stroke's opacity. */
export function paintBitmapMask(frame: BitmapFrame, mask: BitmapFrame, ink: PaintInk, reuse?: BitmapFrame) {
  const box = mask.bounds;
  const colour = reuse?.bounds === box ? reuse : createBitmapFrame(box);
  const ctx = colour.context;
  ctx.clearRect(0, 0, box.width, box.height);
  ctx.fillStyle = bitmapInk(colour, ink, box);
  ctx.fillRect(0, 0, box.width, box.height);
  ctx.globalCompositeOperation = "destination-in";
  ctx.drawImage(mask.canvas, 0, 0);
  ctx.globalCompositeOperation = "source-over";
  frame.context.drawImage(colour.canvas, box.x - frame.bounds.x, box.y - frame.bounds.y);
  return colour;
}

/** Visit same-colour source pixels, using horizontal runs rather than one stack entry per pixel. */
export function visitBitmapRegion(pixels: Uint32Array, width: number, seed: number, replace: boolean, available: (i: number) => boolean, include: (i: number) => void) {
  const target = pixels[seed];
  const visit = (i: number) => available(i) && pixels[i] === target;
  if (replace) {
    for (let i = 0; i < pixels.length; i++) if (visit(i)) include(i);
    return;
  }
  const pending = [seed];
  while (pending.length) {
    let left = pending.pop()!;
    if (!visit(left)) continue;
    const first = left - left % width, last = first + width - 1;
    while (left > first && visit(left - 1)) left--;
    let above = false, below = false;
    for (let i = left; i <= last && visit(i); i++) {
      include(i);
      const up = i >= width && visit(i - width);
      const down = i + width < pixels.length && visit(i + width);
      if (up && !above) pending.push(i - width);
      if (down && !below) pending.push(i + width);
      above = up;
      below = down;
    }
  }
}

/** Four-connected exact RGBA fill; matching-colour replacement ignores connectivity. */
export function fillBitmap(frame: BitmapFrame, point: BitmapPoint, colour: PaintInk, replace: boolean, visited?: Uint8Array): boolean {
  const { context: ctx, bounds: { x, y, width, height } } = frame;
  const column = point.x - x, row = point.y - y;
  if (column < 0 || column >= width || row < 0 || row >= height) return false;
  const seed = row * width + column;
  if (visited?.[seed]) return false;
  const image = ctx.getImageData(0, 0, width, height);
  const pixels = new Uint32Array(image.data.buffer);
  const target = pixels[seed];
  let solid: number | undefined;
  if (typeof colour === "string") {
    const swatch = createBitmapFrame({ x: 0, y: 0, width: 1, height: 1 });
    swatch.context.fillStyle = cssInk(colour);
    swatch.context.fillRect(0, 0, 1, 1);
    solid = new Uint32Array(swatch.context.getImageData(0, 0, 1, 1).data.buffer)[0];
    if (solid === target) return false;
  }
  const mask = solid === undefined ? new Uint8Array(pixels.length) : undefined;
  let minX = column, minY = row, maxX = column, maxY = row;
  function include(i: number) {
    if (visited) visited[i] = 1;
    if (mask) mask[i] = 1;
    else pixels[i] = solid!;
    const rx = i % width, ry = Math.floor(i / width);
    minX = Math.min(minX, rx); maxX = Math.max(maxX, rx);
    minY = Math.min(minY, ry); maxY = Math.max(maxY, ry);
  }
  visitBitmapRegion(pixels, width, seed, replace, (i) => !visited?.[i] && !mask?.[i], include);
  const span = maxX - minX + 1;
  const box = { x: x + minX, y: y + minY, width: span, height: maxY - minY + 1 };
  if (!mask) {
    ctx.putImageData(image, 0, 0, minX, minY, box.width, box.height);
    return true;
  }
  const swatch = createBitmapFrame(box);
  swatch.context.fillStyle = bitmapInk(swatch, colour, box, point);
  swatch.context.fillRect(0, 0, swatch.bounds.width, swatch.bounds.height);
  const pixelsInk = new Uint32Array(swatch.context.getImageData(0, 0, swatch.bounds.width, swatch.bounds.height).data.buffer);
  let changed = false;
  for (let j = minY; j <= maxY; j++) for (let i = minX; i <= maxX; i++) {
    const p = j * width + i;
    if (!mask[p]) continue;
    const next = pixelsInk[(j - minY) * span + i - minX];
    if (next !== target) { pixels[p] = next; changed = true; }
  }
  if (changed) ctx.putImageData(image, 0, 0, minX, minY, box.width, box.height);
  return changed;
}
