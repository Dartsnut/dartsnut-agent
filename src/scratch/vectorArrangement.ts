import type paper from "paper";
import { copyVector, exportVector, newVectorElement, setVectorTransform, UnsafeVectorEdit, vectorTransform, type VectorDocument, type VectorFile, type VectorPlacement } from "./vectorSvg";
import { selectionBounds, transformedBounds, type VectorBox, type VectorSelectionItem } from "./vectorSelectionGeometry";

export type Arrangement = "group" | "ungroup" | "forward" | "backward" | "front" | "back" | "delete";
export type VectorSelectionRevision = { file: VectorFile; indices: number[]; bounds?: VectorBox };
export type VectorClipboard = { nodes: SVGElement[]; dependencies: SVGElement[]; bounds: VectorBox; placement: VectorPlacement };
export type SelectionTransform = (matrix: DOMMatrixReadOnly) => VectorSelectionRevision | null;

const structural = /^(?:title|desc|defs|metadata)$/;
const inheritedPaint: Record<string, string> = {
  color: "black", fill: "black", "fill-rule": "nonzero", "fill-opacity": "1", stroke: "none", "stroke-width": "1",
  "stroke-opacity": "1", "stroke-linecap": "butt", "stroke-linejoin": "miter", "stroke-miterlimit": "4",
  "stroke-dasharray": "none", "stroke-dashoffset": "0", visibility: "visible", "paint-order": "normal", "stop-color": "black",
  "stop-opacity": "1", "font-family": "sans-serif", "font-size": "16px", "font-weight": "normal", "font-style": "normal", "text-anchor": "start",
};
const urlRef = /url\(\s*(['"]?)#([\w:.-]+)\1\s*\)/gi;
const ungroupNotice = "This group uses SVG styling or references that cannot be separated without changing its appearance.";

function transformOf(node: SVGElement): DOMMatrix {
  const transform = vectorTransform(node.getAttribute("transform") ?? "");
  if (!transform) throw new UnsafeVectorEdit("This SVG object has a transform the paint editor does not understand.");
  return transform;
}

function finish(draft: VectorDocument, selected: readonly SVGElement[], placement: VectorPlacement): VectorSelectionRevision {
  const set = new Set<Element>(selected);
  return {
    file: exportVector(draft, placement),
    indices: Array.from(draft.root.children).flatMap((node, index) => set.has(node) ? [index] : []),
  };
}

function reusableDraft(draft: VectorDocument, selected: readonly SVGElement[], placement: VectorPlacement) {
  const root = draft.root;
  const viewport = ["width", "height", "viewBox", "preserveAspectRatio"].map((name) => [name, root.getAttribute(name)] as const);
  const set = new Set<Element>(selected);
  const indices = Array.from(root.children).flatMap((node, index) => set.has(node) ? [index] : []);
  return (bounds: VectorBox | undefined): VectorSelectionRevision => {
    const file = exportVector(draft, placement, bounds);
    if (file.placement) for (const [name, value] of viewport) {
      if (value === null) root.removeAttribute(name);
      else root.setAttribute(name, value);
    }
    return { file, indices, bounds };
  };
}

function references(element: Element): Set<string> {
  const result = new Set<string>();
  for (const attr of Array.from(element.attributes)) {
    if (attr.localName === "href" && attr.value.trim().startsWith("#")) result.add(attr.value.trim().slice(1));
    for (const match of attr.value.matchAll(urlRef)) result.add(match[2]);
  }
  return result;
}

function preserveInheritance(source: SVGElement, child: SVGElement, defaults: boolean) {
  for (const [name, fallback] of Object.entries(inheritedPaint)) {
    const inline = child.style.getPropertyValue(name);
    const own = inline || child.getAttribute(name);
    if (own && own !== "inherit" && own !== "unset") continue;
    const value = source.style.getPropertyValue(name) || source.getAttribute(name);
    const resolved = value && value !== "inherit" && value !== "unset" ? value : defaults ? fallback : null;
    if (!resolved) continue;
    if (inline) child.style.setProperty(name, resolved, child.style.getPropertyPriority(name));
    else child.setAttribute(name, resolved);
  }
}

function protectReferences(root: SVGSVGElement, removed: readonly SVGElement[], descendants: boolean) {
  const ids = new Set<string>();
  for (const node of removed) {
    if (node.id) ids.add(node.id);
    if (descendants) for (const child of node.querySelectorAll("[id]")) ids.add(child.id);
  }
  if (ids.size && [root, ...root.querySelectorAll("*")].some((node) => !removed.some((removedNode) => descendants ? removedNode.contains(node) : node === removedNode)
    && [...references(node)].some((id) => ids.has(id)))) {
    throw new UnsafeVectorEdit("Other SVG artwork refers to this selection. This change would also change that artwork.");
  }
}

export function reorderLayers<T>(layers: readonly T[], chosen: ReadonlySet<T>, action: "front" | "back" | "forward" | "backward"): T[] {
  const ordered = layers.slice();
  if (action === "front" || action === "back") {
    const rest = ordered.filter((layer) => !chosen.has(layer));
    const selected = ordered.filter((layer) => chosen.has(layer));
    return action === "front" ? [...rest, ...selected] : [...selected, ...rest];
  }
  const step = action === "forward" ? 1 : -1;
  for (let i = step === 1 ? ordered.length - 2 : 1; i >= 0 && i < ordered.length; i -= step) {
    if (chosen.has(ordered[i]) && !chosen.has(ordered[i + step])) [ordered[i], ordered[i + step]] = [ordered[i + step], ordered[i]];
  }
  return ordered;
}

export function arrangeSelection(document: VectorDocument, items: readonly VectorSelectionItem[], action: Arrangement, placement: VectorPlacement): VectorSelectionRevision | null {
  if (!items.length || action === "group" && items.length < 2) return null;
  const draft = copyVector(document);
  const root = draft.root;
  const selected = items.map(({ index }) => root.children[index] as SVGElement);
  if (action === "group") {
    const group = newVectorElement(draft, "g");
    selected[selected.length - 1].after(group);
    group.append(...selected);
    return finish(draft, [group], placement);
  }
  if (action === "ungroup") {
    const groups = selected.filter((node) => node.localName === "g");
    if (!groups.length) return null;
    protectReferences(root, groups, false);
    const next: SVGElement[] = [];
    for (const group of selected) {
      if (group.localName !== "g") { next.push(group); continue; }
      for (const attr of Array.from(group.attributes)) {
        if (attr.name === "id" || attr.name === "transform" || attr.name === "style" || attr.name === "opacity" && Number(attr.value) === 1
          || Object.hasOwn(inheritedPaint, attr.name)) continue;
        throw new UnsafeVectorEdit(ungroupNotice);
      }
      if (Array.from(group.style).some((name) => !Object.hasOwn(inheritedPaint, name) && !(name === "opacity" && Number(group.style.opacity) === 1))) throw new UnsafeVectorEdit(ungroupNotice);
      const transform = transformOf(group);
      const children = Array.from(group.children) as SVGElement[];
      if (children.some((child) => structural.test(child.localName))) throw new UnsafeVectorEdit(ungroupNotice);
      for (const child of children) {
        preserveInheritance(group, child, false);
        if (!transform.isIdentity) setVectorTransform(child, transform.multiply(transformOf(child)));
        group.before(child);
        next.push(child);
      }
      group.remove();
    }
    return finish(draft, next, placement);
  }
  if (action === "delete") {
    protectReferences(root, selected, true);
    for (const node of selected) node.remove();
    return finish(draft, [], placement);
  }

  const layers = Array.from(root.children).filter((node) => node.namespaceURI === root.namespaceURI && !structural.test(node.localName));
  const ordered = reorderLayers(layers, new Set<Element>(selected), action);
  if (ordered.every((node, i) => node === layers[i])) return null;
  const slots = layers.map((node) => {
    const marker = root.ownerDocument.createComment("");
    node.replaceWith(marker);
    return marker;
  });
  slots.forEach((slot, i) => slot.replaceWith(ordered[i]));
  return finish(draft, selected, placement);
}

export function prepareSelectionTransform(document: VectorDocument, scope: paper.PaperScope, items: readonly VectorSelectionItem[],
  placement: VectorPlacement, duplicate: boolean): SelectionTransform | undefined {
  if (!items.length) return;
  if (duplicate) {
    const copied = copySelection(document, items, placement);
    return copied ? preparePaste(document, copied, placement) : undefined;
  }
  const draft = copyVector(document);
  const inverse = draft.toSource.inverse();
  const selected = items.map(({ index }) => draft.root.children[index] as SVGElement);
  protectReferences(draft.root, selected, true);
  const transforms = selected.map(transformOf);
  const revision = reusableDraft(draft, selected, placement);
  return (matrix) => {
    if (matrix.isIdentity) return null;
    const transform = inverse.multiply(matrix).multiply(draft.toSource);
    selected.forEach((node, i) => setVectorTransform(node, transform.multiply(transforms[i])));
    return revision(transformedBounds(scope, items, matrix));
  };
}

export function transformSelection(document: VectorDocument, scope: paper.PaperScope, items: readonly VectorSelectionItem[], matrix: DOMMatrixReadOnly,
  placement: VectorPlacement, duplicate = false): VectorSelectionRevision | null {
  return matrix.isIdentity && !duplicate ? null : prepareSelectionTransform(document, scope, items, placement, duplicate)?.(matrix) ?? null;
}

export function copySelection(document: VectorDocument, items: readonly VectorSelectionItem[], placement: VectorPlacement): VectorClipboard | undefined {
  const bounds = selectionBounds(items);
  if (!bounds) return;
  const root = document.root;
  const nodes = items.map(({ element }) => {
    const copy = element.cloneNode(true) as SVGElement;
    preserveInheritance(root, copy, true);
    setVectorTransform(copy, document.toSource.multiply(transformOf(element)));
    return copy;
  });
  const dependencies: SVGElement[] = [];
  const ownIds = new Set<string>();
  const included = [...nodes, ...nodes.flatMap((node) => Array.from(node.querySelectorAll("*")))];
  for (const item of included) if (item.id) ownIds.add(item.id);
  const seen = new Set(ownIds);
  for (const item of included) for (const ref of references(item)) {
    if (seen.has(ref)) continue;
    const definition: Element | null = root.ownerDocument.getElementById(ref);
    if (!definition || !root.contains(definition) || definition === root) throw new UnsafeVectorEdit("This selection has an unresolved SVG reference and cannot be copied safely.");
    const copy = definition.cloneNode(true) as SVGElement;
    preserveInheritance(root, copy, true);
    dependencies.push(copy);
    for (const node of [copy, ...copy.querySelectorAll("*")]) {
      if (node.id) seen.add(node.id);
      included.push(node as SVGElement);
    }
  }
  return { nodes, dependencies, bounds, placement };
}

function preparePaste(document: VectorDocument, clip: VectorClipboard, placement: VectorPlacement): (matrix: DOMMatrixReadOnly) => VectorSelectionRevision {
  const draft = copyVector(document);
  const root = draft.root;
  const clone = (node: SVGElement) => root.ownerDocument.importNode(node, true);
  const pasted = clip.nodes.map(clone), dependencies = clip.dependencies.map(clone);
  const copies = [...pasted, ...dependencies].flatMap((node) => [node, ...node.querySelectorAll("*")]);
  const used = new Set(Array.from(root.querySelectorAll("[id]"), (node) => node.id));
  if (root.id) used.add(root.id);
  const replaced = new Map<string, string>();
  let next = 0;
  for (const node of copies) {
    if (!node.id) continue;
    const old = node.id;
    if (replaced.has(old)) throw new UnsafeVectorEdit("This selection contains duplicate SVG IDs and cannot be pasted safely.");
    while (used.has(node.id)) node.id = `dartsnut-copy-${++next}`;
    used.add(node.id);
    replaced.set(old, node.id);
  }
  for (const node of copies) for (const attr of Array.from(node.attributes)) {
    const href = attr.localName === "href" && replaced.get(attr.value.trim().slice(1));
    const value = href && attr.value.trim().startsWith("#") ? `#${href}`
      : attr.value.replace(urlRef, (ref, _quote, id) => replaced.has(id) ? `url(#${replaced.get(id)})` : ref);
    if (value !== attr.value) attr.value = value;
  }
  if (dependencies.length) {
    const defs = newVectorElement(draft, "defs");
    defs.append(...dependencies);
    root.append(defs);
  }
  const inverse = draft.toSource.inverse();
  const transforms = pasted.map(transformOf);
  root.append(...pasted);
  const { x, y, width, height } = clip.bounds;
  const corners = [{ x, y }, { x: x + width, y }, { x, y: y + height }, { x: x + width, y: y + height }];
  const revision = reusableDraft(draft, pasted, placement);
  return (matrix) => {
    const transform = inverse.multiply(matrix);
    pasted.forEach((node, i) => setVectorTransform(node, transform.multiply(transforms[i])));
    const points = corners.map((point) => matrix.transformPoint(point));
    const left = Math.min(...points.map((point) => point.x)), top = Math.min(...points.map((point) => point.y));
    return revision({ x: left, y: top, width: Math.max(...points.map((point) => point.x)) - left, height: Math.max(...points.map((point) => point.y)) - top });
  };
}

export function pasteSelection(document: VectorDocument, clip: VectorClipboard, matrix: DOMMatrixReadOnly, placement: VectorPlacement): VectorSelectionRevision {
  return preparePaste(document, clip, placement)(matrix);
}
