import type paper from "paper";
import { paintFamilies, type PaintFamily, type TextOutline, type TextStyle } from "./paintFonts";
import type { PaintBounds, PaintInk } from "./paintInk";
import { readVectorInk, writeVectorInk } from "./vectorInk";
import { snapVectorPoint, type VectorPoint } from "./vectorGeometry";
import { presentedSvgUrl, type SvgPresentation } from "./svgPresentation";
import { copyVector, exportVector, newVectorElement, setVectorTransform, UnsafeVectorEdit, vectorTransform, type VectorDocument, type VectorPlacement } from "./vectorSvg";

const editableTextMarker = "data-dartsnut-font";
const sizeAttribute = "data-dartsnut-size";

export type VectorTextAnchor = {
  toSource: DOMMatrix;
  index: number;
  fill: PaintInk;
  fillBounds?: PaintBounds;
  text?: string;
  style?: TextStyle;
  imported?: { x: number; y: number; align: number };
};

const textSelector = `text, path[${editableTextMarker}]`;

export function vectorTextAt(document: VectorDocument, scope: paper.PaperScope, point: VectorPoint, currentFill: PaintInk, grid: VectorPlacement, presentation?: SvgPresentation): VectorTextAnchor {
  const paths = Array.from(document.root.querySelectorAll<SVGElement>(textSelector));
  let ordinal = paths.filter((node) => node.localName === "text").length;
  for (let index = paths.length - 1; index >= 0; index--) {
    const path = paths[index];
    const imported = path.localName === "text" ? presentation?.text.get(--ordinal) : undefined;
    const family = imported?.editable?.family ?? path.getAttribute(editableTextMarker) as PaintFamily;
    const size = imported?.editable?.size ?? Number(path.getAttribute(sizeAttribute));
    const text = imported?.editable?.text ?? path.querySelector(":scope > desc")?.textContent;
    const data = path.getAttribute("d");
    if (!imported && (!paintFamilies.includes(family) || !Number.isFinite(size) || size < 1 || size > 128 || !text || !data)) continue;
    let toSource = new DOMMatrix();
    let node: SVGElement | null = path;
    let fill = "", opacity = "", colour = "";
    while (node) {
      fill ||= node.style.fill || node.getAttribute("fill") || "";
      opacity ||= node.style.fillOpacity || node.getAttribute("fill-opacity") || "";
      colour ||= node.style.color || node.getAttribute("color") || "";
      if (node === document.root) break;
      if (node !== path && node.localName !== "g" || node.getAttribute("display") === "none" || node.getAttribute("visibility") === "hidden") break;
      const transform = vectorTransform(node.getAttribute("transform") ?? "");
      if (!transform) break;
      toSource = transform.multiply(toSource);
      node = node.parentElement as SVGElement | null;
    }
    if (node !== document.root) continue;
    toSource = document.toSource.multiply(toSource);
    const local = toSource.inverse().transformPoint(point);
    if (!Number.isFinite(local.x)) continue;
    let bounds = imported?.bounds;
    if (!bounds) {
      scope.activate();
      const geometry = scope.PathItem.create(data!);
      geometry.remove();
      bounds = geometry.bounds;
    }
    if (local.x >= bounds.x - 2 && local.y >= bounds.y - 2 && local.x <= bounds.x + bounds.width + 2 && local.y <= bounds.y + bounds.height + 2) {
      if (imported && !imported.editable) throw new UnsafeVectorEdit("This imported text uses a layout that cannot be edited without changing it.");
      const ink = readVectorInk(document, fill === "currentColor" ? colour || "black" : fill || "black", opacity);
      const placement = imported?.editable;
      return { index, toSource: placement ? toSource.translate(placement.x, placement.y) : toSource,
        text: text ?? undefined, style: { family, size }, fill: ink ?? currentFill, fillBounds: bounds, imported: placement };
    }
  }
  const at = snapVectorPoint(point, grid);
  return { index: -1, fill: currentFill, toSource: new DOMMatrix().translate(at.x, at.y).scale(grid.resolution) };
}

export function hideVectorText(document: VectorDocument, anchor: VectorTextAnchor, presentation?: SvgPresentation) {
  const root = presentation?.root.cloneNode(true) as SVGSVGElement | undefined ?? copyVector(document).root;
  root.querySelectorAll(`${textSelector}, [data-dartsnut-preview-text]`)[anchor.index]?.remove();
  return presentedSvgUrl(root);
}

export function writeVectorText(document: VectorDocument, anchor: VectorTextAnchor, text: string, style: TextStyle, outline: TextOutline | null, fill: PaintInk, placement: VectorPlacement) {
  const changedFill = anchor.fill !== fill && JSON.stringify(anchor.fill) !== JSON.stringify(fill);
  if (anchor.text === text && anchor.style?.size === style.size && anchor.style.family === style.family && !changedFill) return null;
  if (!outline && anchor.index < 0) return null;
  const draft = copyVector(document);
  const existing = draft.root.querySelectorAll<SVGElement>(textSelector)[anchor.index];
  if (!outline) {
    existing?.remove();
    return exportVector(draft, placement);
  }
  // The font outline is portable SVG ink; the desc and attributes preserve editing data.
  const path = existing && !anchor.imported ? existing : newVectorElement(draft, "path");
  let transform = anchor.toSource;
  if (existing && anchor.imported) {
    for (const attr of existing.attributes) {
      if (!/^(?:x|y|text-anchor|font-family|font-size|transform)$/.test(attr.name)) path.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
    }
    path.append(...existing.children);
    const local = vectorTransform(existing.getAttribute("transform") ?? "") ?? new DOMMatrix();
    const dx = -anchor.imported.align * outline.advance, dy = -style.size;
    setVectorTransform(path, local.translate(anchor.imported.x + dx, anchor.imported.y + dy));
    transform = transform.translate(dx, dy);
    existing.replaceWith(path);
  }
  let description = Array.from(path.children).find((child) => child.localName === "desc");
  if (!description) {
    description = newVectorElement(draft, "desc");
    path.prepend(description);
  }
  description.textContent = text;
  path.setAttribute(editableTextMarker, style.family);
  path.setAttribute(sizeAttribute, String(style.size));
  path.setAttribute("d", outline.path);
  if (!existing || changedFill) writeVectorInk(draft, path, "fill", fill, outline.bounds);
  if (!existing) {
    path.setAttribute("stroke", "none");
    setVectorTransform(path, document.toSource.inverse().multiply(anchor.toSource));
    draft.root.append(path);
  }
  const { x, y, width, height } = outline.bounds;
  const corners = [[x, y], [x + width, y], [x, y + height], [x + width, y + height]].map(([x, y]) => transform.transformPoint({ x, y }));
  const xs = corners.map((point) => point.x), ys = corners.map((point) => point.y);
  const left = Math.min(...xs), top = Math.min(...ys);
  return exportVector(draft, placement, { x: left, y: top, width: Math.max(...xs) - left, height: Math.max(...ys) - top });
}
