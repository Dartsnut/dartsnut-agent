import { artworkImageUrl, type ScratchArtwork, type ScratchArtworkSource } from "./artwork";
import { outlinePaintText, paintFamilies, svgFontFamilies, type PaintFamily } from "./paintFonts";
import type { PaintBounds } from "./paintInk";
import { readVectorXml } from "./vectorSvg";

const ns = "http://www.w3.org/2000/svg";
const xlink = "http://www.w3.org/1999/xlink";
const xml = "http://www.w3.org/XML/1998/namespace";
const archiveMember = /^(?!\.{1,2}$)[^/\\:\u0000-\u001f\u007f]+\.(?:png|jpe?g|gif|bmp)$/i;
const scalar = /^[+-]?(?:\d*\.\d+|\d+\.?)(?:e[+-]?\d+)?(?:px)?$/i;

export type ImportedTextLayout = {
  bounds: PaintBounds;
  editable?: { x: number; y: number; align: number; family: PaintFamily; size: number; text: string };
};
export type SvgPresentation = {
  root: SVGSVGElement;
  text: ReadonlyMap<number, ImportedTextLayout>;
  images: ReadonlyMap<string, string>;
};

export function svgProperty(node: Element, name: string, fallback: string) {
  for (let element: Element | null = node; element; element = element.parentElement) {
    const value = (element as SVGElement).style?.getPropertyValue(name) || element.getAttribute(name);
    if (value && value !== "inherit") return value;
  }
  return fallback;
}

function number(value: string | null | undefined, fallback = 0) {
  const first = value?.trim().match(/^[+-]?(?:\d*\.\d+|\d+\.?)(?:e[+-]?\d+)?/i)?.[0];
  return first === undefined ? fallback : Number(first);
}

async function outlineImportedText(node: SVGTextElement, index: number) {
  const size = number(svgProperty(node, "font-size", "16"), 16);
  if (!(size > 0) || size > 4096) return null;
  const families = svgFontFamilies(svgProperty(node, "font-family", "Sans Serif"));
  const alignValue = svgProperty(node, "text-anchor", "start");
  const align = alignValue === "middle" ? 0.5 : alignValue === "end" ? 1 : 0;
  const italic = /^(?:italic|oblique)$/.test(svgProperty(node, "font-style", "normal"));
  const weight = svgProperty(node, "font-weight", "normal");
  const bold = /^(?:bold|bolder)$/.test(weight) || number(weight) >= 600;
  const preserve = node.getAttributeNS(xml, "space") === "preserve";
  const xmlDoc = node.ownerDocument;
  const group = xmlDoc.createElementNS(ns, "g");
  for (const attr of node.attributes) {
    if (!/^(?:x|y|dx|dy|rotate|textLength|lengthAdjust)$/.test(attr.name)) group.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
  }
  group.setAttribute("data-dartsnut-preview-text", String(index));
  let x = number(node.getAttribute("x")) + number(node.getAttribute("dx"));
  let y = number(node.getAttribute("y")) + number(node.getAttribute("dy"));
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  const pieces: { text: string; node?: Element }[] = [];
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) pieces.push({ text: child.textContent ?? "" });
    else if (child instanceof Element && child.localName === "tspan") pieces.push({ text: child.textContent ?? "", node: child });
  }
  for (const [i, piece] of pieces.entries()) {
    const part = piece.node;
    const anchored = i === 0 || part?.hasAttribute("x");
    x = number(part?.getAttribute("x"), x) + number(part?.getAttribute("dx"));
    y = number(part?.getAttribute("y"), y) + number(part?.getAttribute("dy"));
    let value = preserve ? piece.text.replace(/[\r\n]/g, " ") : piece.text.replace(/\s+/g, " ");
    if (!preserve && anchored) value = value.trimStart();
    const outline = await outlinePaintText(value, { family: families[0], size }, families, italic);
    if (!outline) continue;
    const px = x - (anchored ? align * outline.advance : 0), py = y - size;
    const path = xmlDoc.createElementNS(ns, "path");
    path.setAttribute("d", outline.path);
    path.setAttribute("transform", `translate(${px} ${py})`);
    if (bold && svgProperty(node, "stroke", "none") === "none") {
      path.setAttribute("stroke", svgProperty(node, "fill", "black"));
      path.setAttribute("stroke-width", String(size / 32));
      path.setAttribute("stroke-opacity", svgProperty(node, "fill-opacity", "1"));
    }
    group.append(path);
    const ink = outline.bounds;
    left = Math.min(left, px + ink.x); top = Math.min(top, py + ink.y);
    right = Math.max(right, px + ink.x + ink.width); bottom = Math.max(bottom, py + ink.y + ink.height);
    x = px + outline.advance;
  }
  node.replaceWith(group);
  if (left === Infinity) return null;
  // Ordinary single-line labels are editable in place. Don't flatten strings
  // with per-glyph positioning or turn styled tspans into a different layout.
  const editable = !italic && !bold && size <= 128 && !preserve && paintFamilies.includes(families[0] as PaintFamily)
    && Array.from(node.children).every((child) => ["desc", "title", "metadata"].includes(child.localName))
    && !["dx", "dy", "rotate", "textLength", "lengthAdjust"].some((attr) => node.hasAttribute(attr))
    && ["x", "y"].every((attr) => !node.hasAttribute(attr) || scalar.test(node.getAttribute(attr)!.trim()))
    ? { x: number(node.getAttribute("x")), y: number(node.getAttribute("y")), align,
      text: pieces.map((piece) => piece.text).join("").replace(/\s+/g, " ").trim(), family: families[0] as PaintFamily, size } : undefined;
  return { bounds: { x: left, y: top, width: right - left, height: bottom - top }, editable };
}

export async function svgPresentation(source: ScratchArtworkSource, read: ScratchArtwork["read"]): Promise<SvgPresentation | undefined> {
  if (source.dataFormat !== "svg") return;
  const raw = new TextDecoder().decode(Uint8Array.from(atob(source.bytesBase64), (char) => char.charCodeAt(0)));
  if (!/<(?:[\w.-]+:)?(?:text|image)\b/i.test(raw)) return;
  return renderSvg(readVectorXml(raw, { width: 1, height: 1 }).root, read);
}

export async function renderSvg(root: SVGSVGElement, read: ScratchArtwork["read"]): Promise<SvgPresentation> {
  const text = new Map<number, ImportedTextLayout>();
  const images = new Map<string, string>();
  const assets = new Map<string, Promise<string | undefined>>();
  const nodes = Array.from(root.getElementsByTagNameNS(ns, "text"));
  await Promise.all([
    ...nodes.map(async (node, i) => { const layout = await outlineImportedText(node as SVGTextElement, i); if (layout) text.set(i, layout); }),
    ...Array.from(root.getElementsByTagNameNS(ns, "image"), async (image) => {
      const href = (image.getAttribute("href") ?? image.getAttributeNS(xlink, "href"))?.trim() ?? "";
      if (/^(?:#|data:image\/(?:png|jpeg|gif|bmp|webp)(?:;base64)?,)/i.test(href)) return;
      if (!archiveMember.test(href)) { image.remove(); return; }
      let pending = assets.get(href);
      if (!pending) {
        pending = read(href).then((source) => source.dataFormat !== "svg" ? artworkImageUrl(source) : undefined, () => undefined);
        assets.set(href, pending);
      }
      const embedded = await pending;
      if (!embedded) { image.remove(); return; }
      images.set(href, embedded);
      image.removeAttributeNS(xlink, "href");
      image.setAttribute("href", embedded);
    }),
  ]);
  return { root, text, images };
}

export function presentedSvgUrl(root: SVGSVGElement) {
  return `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(root))}`;
}
