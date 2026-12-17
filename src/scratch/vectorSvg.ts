import type { ArtworkSize } from "./ArtworkViewport";
import type { ScratchArtworkPlacement } from "./appearance";
import type { VectorPoint } from "./vectorGeometry";

const svgNamespace = "http://www.w3.org/2000/svg";
const numberPattern = /[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g;
const staticLinks = /^(?:#[\w:.-]+|data:image\/(?:png|jpeg|gif|bmp|webp);base64,[A-Za-z0-9+/=\s]+)$/i;
const activeNode = /^(?:script|foreignObject|style|animate.*|set|discard|audio|video|iframe|object|embed)$/i;
const activeAttribute = (attribute: Attr, localImages?: ReadonlyMap<string, string>) => {
  const { localName, name, value } = attribute;
  if (/^on/i.test(name) || /^(xml:base|src|srcset)$/i.test(name)) return true;
  if (localName === "href") return !staticLinks.test(value.trim())
    && !(attribute.ownerElement?.localName === "image" && localImages?.has(value.trim()));
  if (localName === "style" && /[\\@]|\/\*/.test(value)) return true;
  return /url\s*\(/i.test(value.replace(/url\(\s*(['"]?)#[\w:.-]+\1\s*\)/gi, ""));
};

export class UnsafeVectorEdit extends Error {}

export type VectorDocument = Readonly<{
  root: SVGSVGElement;
  sourceSize: ArtworkSize;
  /** Map root user coordinates to source pixels (not stage or screen coordinates). */
  toSource: DOMMatrix;
  hasActiveContent: boolean;
}>;

type SourceBox = { x: number; y: number; width: number; height: number };
export type VectorFile = { xml: string; placement?: ScratchArtworkPlacement };
export type VectorPlacement = { pivot: VectorPoint; resolution: number };

function svgNumbers(value: string) {
  return value.match(numberPattern)?.map(Number) ?? [];
}

function viewBoxMapping(root: SVGSVGElement, { width, height }: ArtworkSize): DOMMatrix {
  const [x, y, w, h] = svgNumbers(root.getAttribute("viewBox") ?? "");
  if (!(w > 0 && h > 0)) return new DOMMatrix();
  const [align = "xMidYMid", fit] = (root.getAttribute("preserveAspectRatio") ?? "").trim().split(/\s+/).filter((part) => part && part !== "defer");
  const sx = width / w, sy = height / h;
  if (align === "none") return new DOMMatrix([sx, 0, 0, sy, -x * sx, -y * sy]);
  const scale = fit === "slice" ? Math.max(sx, sy) : Math.min(sx, sy);
  const ax = align.includes("xMin") ? 0 : align.includes("xMax") ? 1 : 0.5;
  const ay = align.includes("YMin") ? 0 : align.includes("YMax") ? 1 : 0.5;
  return new DOMMatrix([scale, 0, 0, scale, (width - w * scale) * ax - x * scale, (height - h * scale) * ay - y * scale]);
}

/** Parse as XML only. Neither this tree nor any of its children may be mounted in the app. */
export function readVectorXml(xml: string, sourceSize: ArtworkSize, localImages?: ReadonlyMap<string, string>): VectorDocument {
  // Refuse DTDs without asking the parser to resolve any entity declarations.
  const cleaned = xml.replace(/<!DOCTYPE(?:[^>'"\[]|"[^"]*"|'[^']*'|\[[\s\S]*?\])*>/gi, "");
  const document = new DOMParser().parseFromString(cleaned, "image/svg+xml");
  const root = document.documentElement;
  if (root.namespaceURI !== svgNamespace || root.localName !== "svg" || document.querySelector("parsererror")) {
    throw new UnsafeVectorEdit("This SVG cannot be opened for vector editing.");
  }
  const elements = [root, ...root.querySelectorAll("*")];
  const hasActiveContent = cleaned !== xml || Boolean(document.createTreeWalker(document, NodeFilter.SHOW_PROCESSING_INSTRUCTION).nextNode())
    || elements.some((element) => activeNode.test(element.localName) || Array.from(element.attributes).some((attr) => activeAttribute(attr, localImages)));
  return { root: root as unknown as SVGSVGElement, sourceSize, toSource: viewBoxMapping(root as unknown as SVGSVGElement, sourceSize), hasActiveContent };
}

export function readVector(bytesBase64: string, sourceSize: ArtworkSize, localImages?: ReadonlyMap<string, string>): VectorDocument {
  const xml = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(bytesBase64), (char) => char.charCodeAt(0)));
  return readVectorXml(xml, sourceSize, localImages);
}

export function newVectorElement<K extends keyof SVGElementTagNameMap>(document: VectorDocument, name: K): SVGElementTagNameMap[K] {
  return document.root.ownerDocument.createElementNS(svgNamespace, name);
}

export function vectorTransform(value: string): DOMMatrix | null {
  let result = new DOMMatrix();
  let from = 0;
  for (const match of value.matchAll(/([A-Za-z]+)\s*\(([^()]*)\)/g)) {
    if (/[^,\s]/.test(value.slice(from, match.index))) return null;
    from = match.index + match[0].length;
    const args = svgNumbers(match[2]);
    const [a, b, c] = args;
    if (!args.every(Number.isFinite) || /[^\s,]/.test(match[2].replace(numberPattern, ""))) return null;
    switch (match[1]) {
      case "matrix": if (args.length !== 6) return null; result = result.multiply(new DOMMatrix(args)); break;
      case "translate": if (args.length !== 1 && args.length !== 2) return null; result.translateSelf(a, b ?? 0); break;
      case "scale": if (args.length !== 1 && args.length !== 2) return null; result.scaleSelf(a, b ?? a); break;
      case "rotate":
        if (args.length === 1) result.rotateSelf(a);
        else if (args.length === 3) result.translateSelf(b, c).rotateSelf(a).translateSelf(-b, -c);
        else return null;
        break;
      case "skewX": if (args.length !== 1) return null; result.skewXSelf(a); break;
      case "skewY": if (args.length !== 1) return null; result.skewYSelf(a); break;
      default: return null;
    }
  }
  return /[^,\s]/.test(value.slice(from)) ? null : result;
}

export function setVectorTransform(node: SVGElement, matrix: DOMMatrixReadOnly) {
  if (matrix.isIdentity) node.removeAttribute("transform");
  else node.setAttribute("transform", `matrix(${matrix.a} ${matrix.b} ${matrix.c} ${matrix.d} ${matrix.e} ${matrix.f})`);
}

export function copyVector(document: VectorDocument): VectorDocument {
  const copy = document.root.ownerDocument.cloneNode(true) as XMLDocument;
  return { ...document, root: copy.documentElement as unknown as SVGSVGElement };
}

export function svgText(root: SVGSVGElement) {
  return new XMLSerializer().serializeToString(root.ownerDocument);
}

/** Set a changed entry only; do not shift authored stage placement when adding margin. */
export function exportVector(document: VectorDocument, { pivot, resolution }: VectorPlacement, extent?: SourceBox): VectorFile {
  if (document.hasActiveContent) throw new UnsafeVectorEdit("Create an editable copy before changing this SVG.");
  const { width, height } = document.sourceSize;
  const left = extent ? Math.min(0, Math.floor(extent.x)) : 0;
  const top = extent ? Math.min(0, Math.floor(extent.y)) : 0;
  const right = extent ? Math.max(width, Math.ceil(extent.x + extent.width)) : width;
  const bottom = extent ? Math.max(height, Math.ceil(extent.y + extent.height)) : height;
  if (left === 0 && top === 0 && right === width && bottom === height) return { xml: svgText(document.root) };
  // A larger viewport would reinterpret percentages and root clipping/filters in imported art.
  if (document.root.hasAttribute("style") || document.root.hasAttribute("transform")
    || ["clip-path", "mask", "filter", "overflow"].some((name) => document.root.hasAttribute(name))
    || Array.from(document.root.querySelectorAll("*")).some((node) => Array.from(node.attributes).some(({ name, value }) =>
      /^(?:x|y|cx|cy|r|rx|ry|x1|x2|y1|y2|width|height|stroke-width|style)$/.test(name) && /[%]|\b(?:em|rem|vw|vh)\b/.test(value)))) {
    throw new UnsafeVectorEdit("This SVG uses relative sizes or clipping. Expanding it could move the original artwork.");
  }
  const inverse = document.toSource.inverse();
  const start = inverse.transformPoint({ x: left, y: top });
  const end = inverse.transformPoint({ x: right, y: bottom });
  const root = document.root;
  root.setAttribute("width", String(right - left));
  root.setAttribute("height", String(bottom - top));
  root.setAttribute("viewBox", `${start.x} ${start.y} ${end.x - start.x} ${end.y - start.y}`);
  root.setAttribute("preserveAspectRatio", "none");
  return { xml: svgText(root), placement: { bitmapResolution: resolution, rotationCenterX: pivot.x - left, rotationCenterY: pivot.y - top } };
}

const simpleNodes = /^(?:g|path|rect|ellipse|circle|line|polyline|polygon|title|desc|metadata)$/;
const simpleAttributes = /^(?:id|transform|d|points|viewBox|preserveAspectRatio|x|y|cx|cy|r|rx|ry|x1|x2|y1|y2|width|height|fill(?:-rule|-opacity)?|stroke(?:-width|-opacity|-linecap|-linejoin|-miterlimit)?|opacity|display|visibility)$/;

/** User-approved copy for files that cannot safely be changed as-is. The source remains untouched. */
export function simplifiedVector(document: VectorDocument) {
  const draft = copyVector(document);
  const root = draft.root;
  const instructions = root.ownerDocument.createTreeWalker(root.ownerDocument, NodeFilter.SHOW_PROCESSING_INSTRUCTION);
  const remove: ProcessingInstruction[] = [];
  for (let item = instructions.nextNode(); item; item = instructions.nextNode()) remove.push(item as ProcessingInstruction);
  for (const instruction of remove) instruction.remove();
  for (const element of [root, ...root.querySelectorAll("*")]) {
    if (element !== root && (element.namespaceURI !== svgNamespace || !simpleNodes.test(element.localName))) {
      element.remove();
      continue;
    }
    for (const attr of Array.from(element.attributes)) {
      if (attr.namespaceURI === "http://www.w3.org/2000/xmlns/") continue;
      if (!simpleAttributes.test(attr.name) || activeAttribute(attr) || /url\s*\(/i.test(attr.value)
        || (/^(?:x|y|cx|cy|r|rx|ry|x1|x2|y1|y2|width|height|stroke-width)$/.test(attr.name) && /[%]|\b(?:em|rem|vw|vh)\b/.test(attr.value))) element.removeAttributeNode(attr);
    }
  }
  root.removeAttribute("transform");
  root.setAttribute("width", String(document.sourceSize.width));
  root.setAttribute("height", String(document.sourceSize.height));
  return svgText(root);
}
