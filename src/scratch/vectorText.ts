import type paper from "paper";
import { paintFamilies, type PaintFamily, type TextOutline, type TextStyle } from "./paintFonts";
import type { PaintBounds, PaintInk } from "./paintInk";
import { readVectorInk, writeVectorInk } from "./vectorInk";
import type { VectorPoint } from "./vectorGeometry";
import { copyVector, exportVector, newVectorElement, setVectorTransform, svgText, vectorTransform, type VectorDocument } from "./vectorSvg";

const editableTextMarker = "data-dartsnut-font";
const sizeAttribute = "data-dartsnut-size";

export type VectorTextAnchor = { toSource: DOMMatrix; index: number; fill: PaintInk; fillBounds?: PaintBounds; text?: string; style?: TextStyle };

function textPaths(document: VectorDocument) {
  return Array.from(document.root.querySelectorAll<SVGPathElement>(`path[${editableTextMarker}]`));
}

export function vectorTextAt(document: VectorDocument, scope: paper.PaperScope, point: VectorPoint, currentFill: PaintInk): VectorTextAnchor {
  const paths = textPaths(document);
  for (let index = paths.length - 1; index >= 0; index--) {
    const path = paths[index];
    const family = path.getAttribute(editableTextMarker) as PaintFamily;
    const size = Number(path.getAttribute(sizeAttribute));
    const text = path.querySelector(":scope > desc")?.textContent;
    if (!paintFamilies.includes(family) || !Number.isFinite(size) || size < 1 || size > 128 || !text || !path.getAttribute("d")) continue;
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
    scope.activate();
    const geometry = scope.PathItem.create(path.getAttribute("d")!);
    geometry.remove();
    if (geometry.bounds.expand(2).contains(new scope.Point(local.x, local.y))) {
      const ink = readVectorInk(document, fill === "currentColor" ? colour || "black" : fill || "black", opacity);
      return { index, toSource, text, style: { family, size }, fill: ink ?? currentFill, fillBounds: geometry.bounds };
    }
  }
  return { index: -1, fill: currentFill, toSource: new DOMMatrix().translate(point.x, point.y) };
}

export function hideVectorText(document: VectorDocument, anchor: VectorTextAnchor) {
  const draft = copyVector(document);
  textPaths(draft)[anchor.index]?.remove();
  return `data:image/svg+xml,${encodeURIComponent(svgText(draft.root))}`;
}

export function writeVectorText(document: VectorDocument, anchor: VectorTextAnchor, text: string, style: TextStyle, outline: TextOutline | null, fill: PaintInk, pivot: VectorPoint, resolution: number) {
  const changedFill = anchor.fill !== fill && JSON.stringify(anchor.fill) !== JSON.stringify(fill);
  if (anchor.text === text && anchor.style?.size === style.size && anchor.style.family === style.family && !changedFill) return null;
  if (!outline && anchor.index < 0) return null;
  const draft = copyVector(document);
  const existing = textPaths(draft)[anchor.index];
  if (!outline) {
    existing?.remove();
    return exportVector(draft, pivot, resolution);
  }
  // The font outline is portable SVG ink; the desc and attributes preserve editing data.
  const path = existing ?? newVectorElement(draft, "path");
  const description = newVectorElement(draft, "desc");
  description.textContent = text;
  path.replaceChildren(description);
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
  const corners = [[x, y], [x + width, y], [x, y + height], [x + width, y + height]].map(([x, y]) => anchor.toSource.transformPoint({ x, y }));
  const xs = corners.map((point) => point.x), ys = corners.map((point) => point.y);
  const left = Math.min(...xs), top = Math.min(...ys);
  return exportVector(draft, pivot, resolution, { x: left, y: top, width: Math.max(...xs) - left, height: Math.max(...ys) - top });
}
