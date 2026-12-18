import type paper from "paper";
import { hitVector, vectorObjects, type VectorObject } from "./vectorEdit";
import { vectorDelta, strokeOutline, type VectorPoint } from "./vectorGeometry";
import type { VectorDocument, VectorPlacement } from "./vectorSvg";
import type { SvgPresentation } from "./svgPresentation";

export type VectorBox = VectorPoint & { width: number; height: number };
export type VectorHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "rotate";
export type VectorSelectionItem = { index: number; element: SVGElement; objects: VectorObject[]; bounds: VectorBox };
export type VectorSelectionScene = { items: VectorSelectionItem[]; objects: VectorObject[]; roots: Map<SVGElement, VectorSelectionItem> };

export function vectorBox(a: VectorPoint, b: VectorPoint): VectorBox {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

function union(a: VectorBox, b: VectorBox): VectorBox {
  return vectorBox({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) }, {
    x: Math.max(a.x + a.width, b.x + b.width), y: Math.max(a.y + a.height, b.y + b.height),
  });
}

export function selectionBounds(items: readonly VectorSelectionItem[]): VectorBox | undefined {
  let bounds: VectorBox | undefined;
  for (const item of items) bounds = bounds ? union(bounds, item.bounds) : item.bounds;
  return bounds;
}

export function selectionCenter(box: VectorBox): VectorPoint {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

function strokeWidth(paint: VectorObject["paint"]): number {
  const width = paint["stroke-width"];
  return paint.stroke !== "none" && paint.stroke !== "transparent" && /^[-+.\deE]+(?:px)?$/.test(width) ? Math.max(0, parseFloat(width)) : 0;
}

function objectBounds(scope: paper.PaperScope, { geometry, paint, toSource }: VectorObject, matrix?: DOMMatrixReadOnly): VectorBox {
  const copy = geometry.clone({ insert: false });
  const { a, b, c, d, e, f } = matrix ? matrix.multiply(toSource) : toSource;
  copy.applyMatrix = false;
  copy.transform(new scope.Matrix(a, b, c, d, e, f));
  const width = strokeWidth(paint);
  if (width > 0) {
    copy.strokeColor = new scope.Color("black");
    copy.strokeWidth = width;
    copy.strokeCap = paint["stroke-linecap"] as paper.Path["strokeCap"];
    copy.strokeJoin = paint["stroke-linejoin"] as paper.Path["strokeJoin"];
    copy.miterLimit = Number(paint["stroke-miterlimit"]);
  }
  const { x, y, width: w, height } = width ? copy.strokeBounds : copy.bounds;
  return { x, y, width: w, height };
}

export function transformedBounds(scope: paper.PaperScope, items: readonly VectorSelectionItem[], matrix: DOMMatrixReadOnly): VectorBox | undefined {
  if (matrix.b === 0 && matrix.c === 0) {
    const bounds = selectionBounds(items);
    return bounds && vectorBox(matrix.transformPoint(bounds), matrix.transformPoint({ x: bounds.x + bounds.width, y: bounds.y + bounds.height }));
  }
  let extent: VectorBox | undefined;
  for (const item of items) for (const object of item.objects) {
    const bounds = objectBounds(scope, object, matrix);
    extent = extent ? union(extent, bounds) : bounds;
  }
  return extent;
}

function passiveHitGeometry(scope: paper.PaperScope, document: VectorDocument, presentation?: SvgPresentation) {
  const text = Array.from(document.root.getElementsByTagNameNS(document.root.namespaceURI, "text"));
  return (node: SVGElement): paper.PathItem | null => {
    const value = (name: string, fallback = 0) => {
      const raw = node.getAttribute(name)?.trim();
      return !raw ? fallback : /^[-+.\deE]+(?:px)?$/.test(raw) ? parseFloat(raw) : NaN;
    };
    const x = value("x"), y = value("y");
    if (!Number.isFinite(x + y)) return null;
    if (node.localName === "image") {
      const width = value("width"), height = value("height");
      return width > 0 && height > 0 ? new scope.Path.Rectangle({ rectangle: [x, y, width, height], insert: false }) : null;
    }
    if (node.localName !== "text") return null;
    const layout = presentation?.text.get(text.indexOf(node));
    return layout ? new scope.Path.Rectangle({ rectangle: [layout.bounds.x, layout.bounds.y, layout.bounds.width, layout.bounds.height], insert: false }) : null;
  };
}

export function vectorSelectionScene(document: VectorDocument, scope: paper.PaperScope, presentation?: SvgPresentation): VectorSelectionScene {
  const objects = vectorObjects(document, scope, { selectionGeometry: passiveHitGeometry(scope, document, presentation) });
  const indices = new Map(Array.from(document.root.children, (node, index) => [node, index]));
  const roots = new Map<SVGElement, VectorSelectionItem>();
  const leaves = new Map<SVGElement, VectorSelectionItem>();
  for (const object of objects) {
    let root = object.element;
    while (root.parentElement !== (document.root as Element)) root = root.parentElement as unknown as SVGElement;
    const bounds = objectBounds(scope, object);
    let item = roots.get(root);
    if (item) {
      item.bounds = union(item.bounds, bounds);
      item.objects.push(object);
    } else {
      item = { index: indices.get(root)!, element: root, bounds, objects: [object] };
      roots.set(root, item);
    }
    leaves.set(object.element, item);
  }
  return { items: Array.from(roots.values()), objects, roots: leaves };
}

export function hitSelection(scene: VectorSelectionScene, scope: paper.PaperScope, point: VectorPoint) {
  const hit = hitVector(scene.objects, scope, point, true);
  return hit ? scene.roots.get(hit.object.element) : undefined;
}

export function marqueeSelection(scene: VectorSelectionScene, scope: paper.PaperScope, box: VectorBox): number[] {
  const overlap = (a: VectorBox, b: VectorBox) => a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height;
  let rectangle: paper.Path | undefined;
  return scene.items.filter((item) => overlap(item.bounds, box) && item.objects.some(({ geometry, toSource, paint }) => {
    const { a, b, c, d, e, f } = toSource;
    const stroke = strokeWidth(paint);
    rectangle ??= new scope.Path.Rectangle({ rectangle: [box.x, box.y, box.width, box.height], insert: false });
    const shape = geometry.clone({ insert: false });
    shape.transform(new scope.Matrix(a, b, c, d, e, f));
    // Select objects whose outline or filled area meets the marquee; an empty hole remains empty.
    if (rectangle.bounds.contains(shape.bounds) || shape.intersects(rectangle)
      || (paint.fill !== "none" && paint.fill !== "transparent" && shape.contains(rectangle.bounds.center))) return true;
    if (!stroke) return false;
    const outline = strokeOutline(scope, geometry, stroke, paint["stroke-linecap"], paint["stroke-linejoin"], Number(paint["stroke-miterlimit"]));
    outline.transform(new scope.Matrix(a, b, c, d, e, f));
    return outline.intersects(rectangle) || outline.contains(rectangle.bounds.center) || rectangle.bounds.contains(outline.bounds);
  })).map(({ index }) => index);
}

export function about(point: VectorPoint, matrix: DOMMatrixReadOnly): DOMMatrix {
  return new DOMMatrix().translate(point.x, point.y).multiply(matrix).translate(-point.x, -point.y);
}

export function selectionMatrix(mode: VectorHandle | "move", box: VectorBox, start: VectorPoint, end: VectorPoint,
  { shiftKey, altKey }: { shiftKey: boolean; altKey: boolean }, { pivot, resolution }: VectorPlacement, snapDistance = 0): DOMMatrix {
  const center = selectionCenter(box);
  if (mode === "rotate") {
    const angle = (point: VectorPoint) => Math.atan2(point.y - center.y, point.x - center.x) * 180 / Math.PI;
    const delta = angle(end) - angle(start);
    return about(center, new DOMMatrix().rotate(shiftKey ? Math.round(delta / 45) * 45 : delta));
  }
  const delta = vectorDelta(end.x - start.x, end.y - start.y, resolution, mode === "move" && shiftKey);
  if (!delta.x && !delta.y) return new DOMMatrix();
  if (mode === "move") {
    if (!shiftKey && snapDistance && Math.hypot(center.x + delta.x - pivot.x, center.y + delta.y - pivot.y) <= snapDistance) {
      const aligned = vectorDelta(pivot.x - center.x, pivot.y - center.y, resolution, false);
      return new DOMMatrix().translate(aligned.x, aligned.y);
    }
    return new DOMMatrix().translate(delta.x, delta.y);
  }
  const hx = mode.includes("w") ? -1 : mode.includes("e") ? 1 : 0;
  const hy = mode.includes("n") ? -1 : mode.includes("s") ? 1 : 0;
  const anchor = altKey ? center : { x: center.x - hx * box.width / 2, y: center.y - hy * box.height / 2 };
  const amount = altKey ? 2 : 1;
  let sx = hx && box.width ? 1 + amount * hx * delta.x / box.width : 1;
  let sy = hy && box.height ? 1 + amount * hy * delta.y / box.height : 1;
  if (hx && hy && !shiftKey && box.width && box.height) {
    const scale = Math.max(Math.abs(sx), Math.abs(sy));
    sx = (sx < 0 ? -1 : 1) * scale;
    sy = (sy < 0 ? -1 : 1) * scale;
  }
  const scale = (factor: number, size: number) => {
    if (factor === 1 || !size) return 1;
    const pixels = Math.max(1, Math.round(Math.abs(factor) * size / resolution));
    return (factor < 0 ? -1 : 1) * pixels * resolution / size;
  };
  return about(anchor, new DOMMatrix().scale(scale(sx, box.width), scale(sy, box.height)));
}
