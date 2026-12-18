import { bitmapChanged, copyBitmap, unionBounds, type BitmapFrame, type BitmapPoint } from "./bitmapPaint";
import type { TextOutline } from "./paintFonts";
import { cssInk, inkVisible } from "./paintInk";

export function rasterBitmapText(base: BitmapFrame, at: BitmapPoint, outline: TextOutline, colour: string) {
  if (!inkVisible(colour)) return null;
  const { x, y, width, height } = outline.bounds;
  const left = Math.floor(at.x + x), top = Math.floor(at.y + y);
  const area = { x: left, y: top, width: Math.ceil(at.x + x + width) - left, height: Math.ceil(at.y + y + height) - top };
  const frame = copyBitmap(base, unionBounds(base.bounds, area));
  const { bounds, context } = frame;
  context.save();
  context.translate(at.x - bounds.x, at.y - bounds.y);
  context.fillStyle = cssInk(colour);
  context.fill(new Path2D(outline.path));
  context.restore();
  return bitmapChanged(base, frame, area) ? frame : null;
}
