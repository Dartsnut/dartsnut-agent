import type { ScratchArtwork } from "./artwork";
import type { ArtworkSurface } from "./ArtworkViewport";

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
export function replaceBitmap(artwork: ScratchArtwork, surface: ArtworkSurface, frame: BitmapFrame, onReplaced?: (memberName: string) => void): Promise<boolean> {
  if (surface.source.dataFormat === "svg") return Promise.reject(new Error("Convert vector artwork before editing its pixels."));
  const { x, y, width, height } = frame.bounds;
  const resized = x !== 0 || y !== 0 || width !== surface.sourceSize.width || height !== surface.sourceSize.height;
  return artwork.replace(surface.appearance, {
    fileName: `${surface.appearance.name}.png`,
    bytes: () => encodeBitmapPng(frame),
    placement: resized ? {
      bitmapResolution: surface.appearance.bitmapResolution,
      rotationCenterX: surface.rotationCenter.x - x,
      rotationCenterY: surface.rotationCenter.y - y,
    } : undefined,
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

export function drawShape(frame: BitmapFrame, shape: "rectangle" | "ellipse", box: BitmapBounds, colour: string, outline: number) {
  const { context: ctx, bounds } = frame;
  const { width, height } = box, x = box.x - bounds.x, y = box.y - bounds.y;
  ctx.fillStyle = colour;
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

/** Four-connected exact RGBA fill; matching-colour replacement ignores connectivity. */
export function fillBitmap(frame: BitmapFrame, point: BitmapPoint, colour: string, replace: boolean): boolean {
  const { context: ctx, bounds: { x, y, width, height } } = frame;
  const column = point.x - x, row = point.y - y;
  if (column < 0 || column >= width || row < 0 || row >= height) return false;
  const image = ctx.getImageData(0, 0, width, height);
  const pixels = new Uint32Array(image.data.buffer);
  const seed = row * width + column, target = pixels[seed];
  const swatch = createBitmapFrame({ x: 0, y: 0, width: 1, height: 1 });
  swatch.context.fillStyle = colour;
  swatch.context.fillRect(0, 0, 1, 1);
  const ink = new Uint32Array(swatch.context.getImageData(0, 0, 1, 1).data.buffer)[0];
  if (target === ink) return false;
  if (replace) {
    for (let i = 0; i < pixels.length; i++) if (pixels[i] === target) pixels[i] = ink;
  } else {
    const pending = [seed];
    while (pending.length) {
      let left = pending.pop()!;
      if (pixels[left] !== target) continue;
      const first = left - left % width, last = first + width - 1;
      while (left > first && pixels[left - 1] === target) left--;
      let above = false, below = false;
      for (let i = left; i <= last && pixels[i] === target; i++) {
        pixels[i] = ink;
        const up = i >= width && pixels[i - width] === target;
        const down = i + width < pixels.length && pixels[i + width] === target;
        if (up && !above) pending.push(i - width);
        if (down && !below) pending.push(i + width);
        above = up;
        below = down;
      }
    }
  }
  ctx.putImageData(image, 0, 0);
  return true;
}
