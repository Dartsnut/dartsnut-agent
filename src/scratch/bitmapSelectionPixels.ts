import { createBitmapFrame, type BitmapBounds, type BitmapFrame, type BitmapPoint } from "./bitmapPaint";

export type BitmapHandle = "nw" | "n" | "ne" | "e" | "sw" | "s" | "se" | "w";

export function marqueeBounds(a: BitmapPoint, b: BitmapPoint, image: BitmapBounds): BitmapBounds | undefined {
  const x = Math.max(image.x, Math.floor(Math.min(a.x, b.x)));
  const y = Math.max(image.y, Math.floor(Math.min(a.y, b.y)));
  const right = Math.min(image.x + image.width, Math.floor(Math.max(a.x, b.x)) + 1);
  const bottom = Math.min(image.y + image.height, Math.floor(Math.max(a.y, b.y)) + 1);
  if (right > x && bottom > y) return { x, y, width: right - x, height: bottom - y };
}

export function offsetBitmap(frame: BitmapFrame, x: number, y: number): BitmapFrame {
  return x || y ? { ...frame, bounds: { ...frame.bounds, x: frame.bounds.x + x, y: frame.bounds.y + y } } : frame;
}

export function scaleBitmap(patch: BitmapFrame, bounds: BitmapBounds, flipX = false, flipY = false): BitmapFrame {
  const { width, height } = bounds;
  if (!flipX && !flipY && width === patch.bounds.width && height === patch.bounds.height) {
    return offsetBitmap(patch, bounds.x - patch.bounds.x, bounds.y - patch.bounds.y);
  }
  const frame = createBitmapFrame(bounds);
  const { context: ctx } = frame;
  ctx.translate(flipX ? width : 0, flipY ? height : 0);
  ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
  ctx.drawImage(patch.canvas, 0, 0, width, height);
  ctx.resetTransform();
  return frame;
}

export function bitmapResize(bounds: BitmapBounds, handle: BitmapHandle, delta: BitmapPoint, free: boolean, centre: boolean) {
  const { x, y, width, height } = bounds;
  const sx = handle.includes("e") ? 1 : handle.includes("w") ? -1 : 0;
  const sy = handle.includes("s") ? 1 : handle.includes("n") ? -1 : 0;
  const factor = centre ? 2 : 1;
  let w = width + sx * delta.x * factor;
  let h = height + sy * delta.y * factor;
  if (sx && sy && !free) {
    const scaleX = Math.abs(w / width), scaleY = Math.abs(h / height);
    const scale = Math.abs(scaleX - 1) >= Math.abs(scaleY - 1) ? scaleX : scaleY;
    w = (Math.sign(w) || 1) * width * scale;
    h = (Math.sign(h) || 1) * height * scale;
  }
  const nextWidth = Math.max(1, Math.round(Math.abs(w)));
  const nextHeight = Math.max(1, Math.round(Math.abs(h)));
  const fixedX = x + (sx < 0 ? width : 0);
  const fixedY = y + (sy < 0 ? height : 0);
  return {
    bounds: {
      x: centre ? x + Math.round((width - nextWidth) / 2) : fixedX - (sx * (Math.sign(w) || 1) < 0 ? nextWidth : 0),
      y: centre ? y + Math.round((height - nextHeight) / 2) : fixedY - (sy * (Math.sign(h) || 1) < 0 ? nextHeight : 0),
      width: nextWidth,
      height: nextHeight,
    },
    flipX: w < 0, flipY: h < 0,
  };
}

export function resizeBitmap(patch: BitmapFrame, handle: BitmapHandle, delta: BitmapPoint, free: boolean, centre: boolean) {
  const { bounds, flipX, flipY } = bitmapResize(patch.bounds, handle, delta, free, centre);
  return scaleBitmap(patch, bounds, flipX, flipY);
}

export function rotateBitmap(patch: BitmapFrame, angle: number): BitmapFrame {
  if (Math.abs(Math.sin(angle / 2)) < 1e-8) return patch;
  const { x, y, width, height } = patch.bounds;
  const sin = Math.sin(angle), cos = Math.cos(angle);
  const w = Math.ceil(Math.abs(width * cos) + Math.abs(height * sin) - 1e-8);
  const h = Math.ceil(Math.abs(width * sin) + Math.abs(height * cos) - 1e-8);
  const frame = createBitmapFrame({ x: x + Math.trunc((width - w) / 2), y: y + Math.trunc((height - h) / 2), width: w, height: h });
  const source = patch.context.getImageData(0, 0, width, height).data;
  const output = frame.context.createImageData(w, h);
  // Inverse-sample pixel centres without antialiasing the transparent edges.
  for (let row = 0; row < h; row++) {
    for (let col = 0; col < w; col++) {
      const dx = col + 0.5 - w / 2, dy = row + 0.5 - h / 2;
      const u = Math.floor(dx * cos + dy * sin + width / 2);
      const v = Math.floor(-dx * sin + dy * cos + height / 2);
      if (u < 0 || u >= width || v < 0 || v >= height) continue;
      const i = 4 * (v * width + u), j = 4 * (row * w + col);
      output.data[j] = source[i]; output.data[j + 1] = source[i + 1];
      output.data[j + 2] = source[i + 2]; output.data[j + 3] = source[i + 3];
    }
  }
  frame.context.putImageData(output, 0, 0);
  return frame;
}
