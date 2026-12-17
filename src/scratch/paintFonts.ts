import catalogAsset from "virtual:scratch-paint-fonts";
import type { Font, PathCommand } from "fontkit";

export const paintFamilies = ["Sans Serif", "Serif", "Handwriting", "Marker", "Curly", "Pixel", "中文", "日本語", "한국어"] as const;
export type PaintFamily = typeof paintFamilies[number];
export type TextStyle = { family: PaintFamily; size: number };
export type TextOutline = { path: string; bounds: { x: number; y: number; width: number; height: number }; missing: string };

let catalog: Promise<Record<PaintFamily, { file: string; index?: number }>> | undefined;
const files = new Map<string, Promise<Font[]>>();
const unavailable = "Bundled paint fonts could not be loaded.";

async function loadAsset(url: string | URL) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(unavailable);
  return response;
}

async function loadFont(family: PaintFamily) {
  catalog ??= loadAsset(catalogAsset).then((response) => response.json()).catch((error: unknown) => { catalog = undefined; throw error; });
  const entry = (await catalog)[family];
  if (!entry || !/^[\w.-]+\.(?:ttf|otf|ttc)$/.test(entry.file)) throw new Error(unavailable);
  let pending = files.get(entry.file);
  if (!pending) {
    const url = new URL(entry.file, new URL(catalogAsset, document.baseURI));
    pending = Promise.all([loadAsset(url).then((response) => response.arrayBuffer()), import("fontkit")]).then(([data, { create }]) => {
      // fontkit's browser entry accepts Uint8Array; its declarations describe Node's Buffer.
      const font = create(new Uint8Array(data) as Buffer);
      return "layout" in font ? [font] : font.fonts;
    }).catch((error: unknown) => { files.delete(entry.file); throw error; });
    files.set(entry.file, pending);
  }
  const face = (await pending)[entry.index ?? 0];
  if (!face) throw new Error(unavailable);
  return face;
}

const pathOp: Record<PathCommand["command"], string> = { moveTo: "M", lineTo: "L", quadraticCurveTo: "Q", bezierCurveTo: "C", closePath: "Z" };
const format = (n: number) => String(Math.round(n * 1000) / 1000);

/** A single outline drives SVG display, editable vector objects and bitmap pixels. */
export async function outlinePaintText(text: string, { family, size }: TextStyle): Promise<TextOutline | null> {
  if (!text.trim()) return null;
  const primary = await loadFont(family);
  let sans: Font | undefined, cjk: Font | undefined;
  const baseline = size;
  const lineHeight = size * 1.25;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  const commands: string[] = [];
  const missing = new Set<string>();
  for (const [row, line] of text.normalize("NFC").replaceAll("\t", "    ").split("\n").entries()) {
    let x = 0;
    const y = baseline + row * lineHeight;
    const runs: { face: Font; text: string }[] = [];
    for (const segment of line) {
      const codepoint = segment.codePointAt(0)!;
      let face = primary;
      if (!face.hasGlyphForCodePoint(codepoint)) {
        face = sans ??= await loadFont("Sans Serif");
        if (!face.hasGlyphForCodePoint(codepoint)) {
          face = cjk ??= await loadFont("中文");
          if (!face.hasGlyphForCodePoint(codepoint)) { missing.add(segment); face = primary; }
        }
      }
      const last = runs[runs.length - 1];
      if (last?.face === face) last.text += segment;
      else runs.push({ face, text: segment });
    }
    for (const { face, text } of runs) {
      const scale = size / face.unitsPerEm;
      const { glyphs, positions } = face.layout(text);
      for (let i = 0; i < glyphs.length; i++) {
        const path = glyphs[i].path;
        const { xOffset, yOffset, xAdvance } = positions[i];
        const px = x + xOffset * scale, py = y - yOffset * scale;
        if (path.commands.length) {
          const box = path.bbox;
          left = Math.min(left, px + box.minX * scale);
          top = Math.min(top, py - box.maxY * scale);
          right = Math.max(right, px + box.maxX * scale);
          bottom = Math.max(bottom, py - box.minY * scale);
          for (const { command, args } of path.commands) {
            commands.push(pathOp[command] + args.map((n, j) => format(j % 2 ? py - n * scale : px + n * scale)).join(" "));
          }
        }
        x += xAdvance * scale;
      }
    }
  }
  return commands.length ? { path: commands.join(""), bounds: { x: left, y: top, width: right - left, height: bottom - top }, missing: [...missing].join(" ") } : null;
}
