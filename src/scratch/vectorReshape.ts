import type paper from "paper";
import { vectorObjects, type VectorObject } from "./vectorEdit";
import type { VectorPoint } from "./vectorGeometry";
import { copyVector, exportVector, newVectorElement, setVectorTransform, svgText, UnsafeVectorEdit, vectorTransform, type VectorDocument } from "./vectorSvg";

type PathEdit =
  | { type: "insert"; curve: number; time: number }
  | { type: "move"; nodes: readonly number[]; delta: VectorPoint }
  | { type: "handle"; node: number; side: "in" | "out"; delta: VectorPoint; separate: boolean }
  | { type: "corner" | "curve" | "delete"; nodes: readonly number[] };

export function editReshapePath(path: paper.Path, edit: PathEdit): number | undefined {
  if (edit.type === "insert") {
    if (edit.time <= 1e-8 || edit.time >= 1 - 1e-8) return;
    // Split the actual curve, then give a straight edge's new point visible tangents.
    const curve = path.curves[edit.curve];
    const newPart = curve.divideAt(curve.getLocationAtTime(edit.time));
    if (!newPart) return;
    const node = newPart.segment1;
    if (!node.hasHandles()) node.smooth({ type: "catmull-rom" });
    return node.index;
  }
  if (edit.type === "handle") {
    const node = path.segments[edit.node];
    const side = edit.side === "in" ? "handleIn" : "handleOut";
    const opposite = side === "handleIn" ? "handleOut" : "handleIn";
    const old = node[side], other = node[opposite];
    const next = old.add(edit.delta);
    if (!edit.separate && !next.isZero() && old.isCollinear(other) && old.dot(other) < 0) {
      node[opposite] = next.normalize(-other.length);
    }
    node[side] = next;
    return;
  }
  // Capture nodes before deletion so each original index resolves only once.
  for (const node of edit.nodes.map((index) => path.segments[index])) {
    if (edit.type === "move") node.point = node.point.add(edit.delta);
    else if (edit.type === "corner") node.clearHandles();
    else if (edit.type === "delete") node.remove();
    else if (node.previous && node.next) node.smooth({ type: "catmull-rom" });
    else {
      // An open endpoint gets one usable tangent instead of a handle beyond the path.
      if (node.next) node.handleOut = node.next.point.subtract(node.point).divide(3);
      if (node.previous) node.handleIn = node.previous.point.subtract(node.point).divide(3);
    }
  }
}

type Arc = { curves: number[][]; command: string };
const svgScalar = /[+-]?(?:\d*\.\d+|\d+\.?)(?:e[+-]?\d+)?/iy;
const pathCommand = /[mlhvcsqtaz]/i;
const pathArgs: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };

/** Retain exact SVG arcs unless an edit touches one of its constituent Béziers. */
export function normalizeReshapePath(scope: paper.PaperScope, source: string): { data: string; arcs: Arc[] } {
  if (!/[Aa]/.test(source)) return { data: source, arcs: [] };
  let pos = 0, x = 0, y = 0, startX = 0, startY = 0, command = "", data = "";
  const arcs: Arc[] = [];
  const skipSpace = () => { while (pos < source.length && /[\s,]/.test(source[pos])) ++pos; };
  skipSpace();
  while (pos < source.length) {
    if (pathCommand.test(source[pos])) command = source[pos++];
    const letter = command.toLowerCase(), count = pathArgs[letter], relative = command === letter;
    if (count === undefined) throw new UnsafeVectorEdit("This path has unsupported arc data.");
    const values: number[] = [];
    for (let i = 0; i < count; ++i) {
      skipSpace();
      if (letter === "a" && (i === 3 || i === 4)) {
        if (source[pos] !== "0" && source[pos] !== "1") throw new UnsafeVectorEdit("This path has unsupported arc data.");
        values.push(Number(source[pos++]));
      } else {
        svgScalar.lastIndex = pos;
        const value = svgScalar.exec(source);
        if (!value || !Number.isFinite(Number(value[0]))) throw new UnsafeVectorEdit("This path has unsupported arc data.");
        pos = svgScalar.lastIndex;
        values.push(Number(value[0]));
      }
    }
    if (letter === "a") {
      const endX = values[5] + (relative ? x : 0), endY = values[6] + (relative ? y : 0);
      const native = `A${[...values.slice(0, 5), endX, endY].join(" ")}`;
      if (x !== endX || y !== endY) {
        if (values[0] && values[1]) {
          const arc = new scope.Path({ pathData: `M${x} ${y}${native}`, insert: false });
          arcs.push({ command: native, curves: arc.curves.map((curve) => curve.values) });
          data += native;
        } else data += `L${endX} ${endY}`;
      }
      x = endX; y = endY;
    } else {
      data += command + values.join(" ");
      if (letter === "z") { x = startX; y = startY; command = ""; }
      else if (letter === "h") x = values[0] + (relative ? x : 0);
      else if (letter === "v") y = values[0] + (relative ? y : 0);
      else {
        x = values[count - 2] + (relative ? x : 0);
        y = values[count - 1] + (relative ? y : 0);
        if (letter === "m") { startX = x; startY = y; command = relative ? "l" : "L"; }
      }
    }
    skipSpace();
  }
  return { data, arcs };
}

export function reshapePathData(paths: readonly paper.Path[], arcs: readonly Arc[] = []): string {
  let result = "";
  for (const path of paths) {
    if (path.segments.length < 2) continue;
    const { x, y } = path.firstSegment.point;
    result += `M${x} ${y}`;
    const curves = path.curves;
    for (let i = 0; i < curves.length; ++i) {
      const curve = curves[i];
      const arc = arcs.find(({ curves: expected }) => expected.length && expected.length + i <= curves.length && expected.every((values, j) =>
        curves[i + j].values.every((n, k) => Math.abs(n - values[k]) <= 1e-12)));
      if (arc) { result += arc.command; i += arc.curves.length - 1; }
      else if (curve.hasHandles()) result += `C${curve.values.slice(2).join(" ")}`;
      else if (!path.closed || i < curves.length - 1) result += `L${curve.point2.x} ${curve.point2.y}`;
    }
    if (path.closed) result += "Z";
  }
  return result;
}

export const pathContours = (geometry: paper.PathItem): paper.Path[] => geometry.className === "Path" ? [geometry as paper.Path] : geometry.children as paper.Path[];
const paperMatrix = (scope: paper.PaperScope, { a, b, c, d, e, f }: DOMMatrixReadOnly) => new scope.Matrix(a, b, c, d, e, f);
const shapeAttributes = /^(?:points|x|y|cx|cy|r|rx|ry|x1|x2|y1|y2|width|height)$/;
export const localDelta = (matrix: DOMMatrixReadOnly, delta: VectorPoint) => {
  const { a, b, c, d } = matrix.inverse();
  return { x: a * delta.x + c * delta.y, y: b * delta.x + d * delta.y };
};

export type ReshapeShape = VectorObject & { projected: paper.PathItem; ordinal: number; arcs?: Arc[] };

export function reshapeScene(document: VectorDocument, scope: paper.PaperScope): ReshapeShape[] {
  const elements = new Map(Array.from(document.root.querySelectorAll("*"), (element, i) => [element, i]));
  const sourceArcs = new Map<SVGElement, Arc[]>();
  return vectorObjects(document, scope, {
    preserveUnsupported: true,
    readPath(element, data) {
      if (element.hasAttribute("data-dartsnut-font")) throw new UnsafeVectorEdit("Edit the wording with the Text tool.");
      const normalized = normalizeReshapePath(scope, data);
      if (normalized.arcs.length) sourceArcs.set(element, normalized.arcs);
      return normalized.data;
    },
  }).map((object) => {
    const projected = object.geometry.clone({ insert: false });
    projected.transform(paperMatrix(scope, object.toSource));
    return { ...object, projected, ordinal: elements.get(object.element)!, arcs: sourceArcs.get(object.element) };
  });
}

export type ReshapeChange = { shape: ReshapeShape; geometry?: paper.PathItem; translation?: VectorPoint; duplicate?: boolean; remove?: boolean };

export function renderReshape(document: VectorDocument, scope: paper.PaperScope, changes: readonly ReshapeChange[], pivot?: VectorPoint, resolution = 1) {
  const draft = copyVector(document);
  const elements = draft.root.querySelectorAll<SVGElement>("*");
  let extent: paper.Rectangle | undefined;
  for (const { shape, geometry, translation, duplicate, remove } of changes) {
    let target = elements[shape.ordinal];
    if (remove) { target.remove(); continue; }
    if (duplicate) {
      const copy = target.cloneNode(true) as SVGElement;
      copy.removeAttribute("id");
      for (const child of copy.querySelectorAll("[id]")) child.removeAttribute("id");
      target.after(copy);
      target = copy;
    }
    if (translation) {
      const delta = localDelta(shape.toSource, translation);
      setVectorTransform(target, vectorTransform(target.getAttribute("transform") ?? "")!.translate(delta.x, delta.y));
    }
    if (geometry) {
      const data = reshapePathData(pathContours(geometry), shape.arcs);
      if (!data) { target.remove(); continue; }
      if (target.localName !== "path") {
        const replacement = newVectorElement(draft, "path");
        for (const attr of target.attributes) if (!shapeAttributes.test(attr.name)) replacement.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
        replacement.append(...target.childNodes);
        target.replaceWith(replacement);
        target = replacement;
      }
      target.setAttribute("d", data);
    }
    if (pivot) {
      const { a, b, c, d, e, f } = shape.toSource;
      const base = shape.projected.bounds;
      const projected = geometry?.clone({ insert: false });
      projected?.transform(paperMatrix(scope, shape.toSource));
      const next = projected?.bounds.clone() ?? base.clone();
      if (translation) { next.x += translation.x; next.y += translation.y; }
      const pad = shape.paint.stroke === "none" ? 0 : (parseFloat(shape.paint["stroke-width"]) || 0) * Math.max(Math.hypot(a, c), Math.hypot(b, d)) / 2;
      // Unchanged edges on previously clipped artwork do not expand its viewport.
      const left = next.left < base.left ? Math.floor(next.left - pad) : 0;
      const top = next.top < base.top ? Math.floor(next.top - pad) : 0;
      const right = next.right > base.right ? Math.ceil(next.right + pad) : document.sourceSize.width;
      const bottom = next.bottom > base.bottom ? Math.ceil(next.bottom + pad) : document.sourceSize.height;
      const box = new scope.Rectangle(Math.min(0, left), Math.min(0, top),
        Math.max(document.sourceSize.width, right) - Math.min(0, left),
        Math.max(document.sourceSize.height, bottom) - Math.min(0, top));
      extent = extent ? extent.unite(box) : box;
    }
  }
  return pivot ? exportVector(draft, { pivot, resolution }, extent) : { xml: svgText(draft.root) };
}
