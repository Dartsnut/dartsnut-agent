import type paper from "paper";
import { createVectorMark, snapVectorPoint, strokeOutline, strokeRegion, vectorParts, type VectorModifiers, type VectorPoint, type VectorStyle, type VectorTool } from "./vectorGeometry";
import { copyVector, exportVector, newVectorElement, setVectorTransform, UnsafeVectorEdit, vectorTransform, type VectorDocument, type VectorFile, type VectorPlacement } from "./vectorSvg";
import { applyVectorSelectionStyle, keepVectorInk, readVectorInk, writeVectorInk, writeVectorStrokeWidth } from "./vectorInk";
import { inkVisible, splitInk } from "./paintInk";

const geometryAttribute = /^(?:d|points|x|y|cx|cy|r|rx|ry|x1|x2|y1|y2|width|height|pathLength)$/;
const styleValue = (node: SVGElement, name: string) => node.style.getPropertyValue(name) || node.getAttribute(name) || "";
const solid = (paint: string) => paint !== "none" && paint !== "transparent";
const unsupported = () => new UnsafeVectorEdit("This operation may change SVG features the paint editor does not understand.");

const paintDefaults = {
  fill: "black", "fill-rule": "nonzero", "fill-opacity": "1", stroke: "none", "stroke-width": "1",
  "stroke-opacity": "1", "stroke-linecap": "butt", "stroke-linejoin": "miter", "stroke-miterlimit": "4",
  "stroke-dasharray": "none", visibility: "visible", color: "black",
};
type Paint = typeof paintDefaults;
export type VectorObject = Readonly<{
  element: SVGElement;
  geometry: paper.PathItem;
  /** Maps this object's local geometry to source pixels. */
  toSource: DOMMatrix;
  paint: Paint;
}>;

type Gesture = Readonly<{ tool: VectorTool; points: readonly VectorPoint[]; style: VectorStyle; modifiers: VectorModifiers }>;

function svgLength(value: string) {
  if (!/^[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?(?:px)?$/.test(value.trim())) throw unsupported();
  return parseFloat(value);
}

type ReadPath = (element: SVGElement, data: string) => string;

function shapePath(scope: paper.PaperScope, node: SVGElement, readPath?: ReadPath): paper.PathItem {
  const attr = (name: string, fallback = 0) => node.hasAttribute(name) ? svgLength(node.getAttribute(name)!) : fallback;
  switch (node.localName) {
    case "path": {
      const d = node.getAttribute("d");
      return d ? scope.PathItem.create(readPath ? readPath(node, d) : d) : new scope.Path({ insert: false });
    }
    case "line": return new scope.Path({ segments: [[attr("x1"), attr("y1")], [attr("x2"), attr("y2")]], insert: false });
    case "circle": return new scope.Path.Circle({ center: [attr("cx"), attr("cy")], radius: attr("r"), insert: false });
    case "ellipse": {
      const cx = attr("cx"), cy = attr("cy"), rx = attr("rx"), ry = attr("ry");
      return new scope.Path.Ellipse({ rectangle: [cx - rx, cy - ry, 2 * rx, 2 * ry], insert: false });
    }
    case "rect": {
      const width = attr("width"), height = attr("height");
      const rx = attr("rx", attr("ry")), ry = attr("ry", rx);
      return new scope.Path.Rectangle({ rectangle: new scope.Rectangle(attr("x"), attr("y"), width, height), radius: new scope.Size(Math.min(rx, width / 2), Math.min(ry, height / 2)), insert: false });
    }
    case "polyline":
    case "polygon": {
      const values = node.getAttribute("points")?.match(/[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g)?.map(Number) ?? [];
      const segments: [number, number][] = [];
      for (let i = 0; i + 1 < values.length; i += 2) segments.push([values[i], values[i + 1]]);
      return new scope.Path({ segments, closed: node.localName === "polygon", insert: false });
    }
    default: throw unsupported();
  }
}

/** Ordered editable leaf shapes; selection may supply hit geometry for additional passive objects. */
export function vectorObjects(document: VectorDocument, scope: paper.PaperScope, options?: {
  selectionGeometry?: (node: SVGElement) => paper.PathItem | null;
  preserveUnsupported?: true;
  readPath?: ReadPath;
}): VectorObject[] {
  if (document.hasActiveContent || document.root.hasAttribute("transform")) throw unsupported();
  scope.activate();
  const objects: VectorObject[] = [];
  const referenced = options?.preserveUnsupported ? new Set<string>() : undefined;
  if (referenced) {
    for (const element of [document.root, ...document.root.querySelectorAll("*")]) {
      for (const attribute of element.attributes) {
        if (attribute.localName === "href" && attribute.value.startsWith("#")) referenced.add(attribute.value.slice(1));
        for (const match of attribute.value.matchAll(/url\(\s*['"]?#([\w:.-]+)['"]?\s*\)/gi)) referenced.add(match[1]);
      }
    }
  }
  const visit = (node: SVGElement, parent: DOMMatrix, inherited: Paint) => {
    if (referenced?.has(node.id) || /^(?:title|desc|defs|metadata)$/.test(node.localName) || styleValue(node, "display") === "none" || styleValue(node, "opacity") === "0") return;
    if (["clip-path", "mask", "filter", "marker", "marker-start", "marker-mid", "marker-end", "vector-effect"].some((key) => {
      const value = styleValue(node, key);
      return value && value !== "none";
    }) || Array.from(node.style).some((key) => geometryAttribute.test(key) || key === "transform")) throw unsupported();
    const transform = vectorTransform(node.getAttribute("transform") ?? "");
    if (!transform || !Number.isFinite(transform.inverse().a)) throw unsupported();
    const toSource = transform.isIdentity ? parent : parent.multiply(transform);
    const paint = { ...inherited };
    for (const key of Object.keys(paint) as (keyof Paint)[]) {
      const value = styleValue(node, key);
      if (value && value !== "inherit") paint[key] = value;
    }
    if (node === document.root || node.localName === "g") {
      for (const child of node.children) {
        if (child.namespaceURI !== node.namespaceURI) continue;
        const before = objects.length;
        try {
          visit(child as SVGElement, toSource, paint);
        } catch (error) {
          if (!(error instanceof UnsafeVectorEdit)) throw error;
          if (!options?.preserveUnsupported) {
            if (!options?.selectionGeometry || node !== document.root) throw error;
            // Don't select part of a group whose bounds we can't establish.
            objects.length = before;
          }
        }
      }
      return;
    }
    if (paint.visibility === "hidden" || paint.visibility === "collapse") return;
    if (!options?.selectionGeometry && (node.localName === "image" || node.localName === "text")) return;
    const geometry = options?.selectionGeometry?.(node) ?? shapePath(scope, node, options?.readPath);
    // Paper's path-data constructor inserts by default; keep the project empty.
    geometry.remove();
    geometry.fillRule = paint["fill-rule"] === "evenodd" ? "evenodd" : "nonzero";
    if (!geometry.isEmpty()) objects.push({ element: node, geometry, paint, toSource });
  };
  visit(document.root, document.toSource, paintDefaults);
  return objects;
}

/** Fill a topmost edge or enclosing shape, including the inside of a hollow closed shape. */
export function hitVector(objects: readonly VectorObject[], scope: paper.PaperScope, point: VectorPoint, forSelection = false) {
  for (let i = objects.length - 1; i >= 0; --i) {
    const object = objects[i], { geometry, paint, toSource } = object;
    const at = toSource.inverse().transformPoint(point);
    const width = solid(paint.stroke) ? svgLength(paint["stroke-width"]) : 0;
    const miter = Number(paint["stroke-miterlimit"]);
    if (width > 0 && geometry.bounds.expand(width * Math.max(2, miter)).contains(at)) {
      if (!forSelection && paint["stroke-dasharray"] !== "none") throw unsupported();
      const stroke = strokeOutline(scope, geometry, width, paint["stroke-linecap"], paint["stroke-linejoin"], miter);
      if (stroke.contains(at)) return { object, channel: "stroke", at, hole: undefined } as const;
    }
    const closed = geometry instanceof scope.Path ? geometry.closed : (geometry.children as paper.Path[]).some((child) => child.closed);
    if ((solid(paint.fill) || closed) && geometry.contains(at)) return { object, channel: "fill", at, hole: undefined } as const;
    if (!forSelection && solid(paint.fill) && geometry instanceof scope.CompoundPath) {
      let hole: paper.Path | undefined;
      for (const child of geometry.children as paper.Path[]) {
        if (child.closed && child.contains(at) && (!hole || Math.abs(child.area) < Math.abs(hole.area))) hole = child;
      }
      if (hole) return { object, channel: "fill", at, hole } as const;
    }
  }
  return null;
}

function subtract(geometry: paper.PathItem, eraser: paper.PathItem): paper.PathItem | null {
  const cut = geometry.subtract(eraser, { insert: false });
  const area = (item: paper.PathItem) => Math.abs((item as paper.Path | paper.CompoundPath).area);
  return Math.abs(area(geometry) - area(cut)) > 1e-5 ? cut : null;
}

function eraseVector(draft: VectorDocument, scope: paper.PaperScope, points: readonly VectorPoint[], size: number, selected: readonly number[]) {
  const eraser = strokeRegion(scope, points, size);
  const objects = vectorObjects(draft, scope);
  function erase(candidates: readonly VectorObject[]) {
  let changed = false;
  for (const { element, geometry, toSource, paint } of candidates) {
    const filled = solid(paint.fill), stroked = solid(paint.stroke) && svgLength(paint["stroke-width"]) > 0;
    if (!filled && !stroked) continue;
    const inverse = toSource.inverse();
    const cutter = eraser.clone({ insert: false });
    cutter.transform(new scope.Matrix(inverse.a, inverse.b, inverse.c, inverse.d, inverse.e, inverse.f));
    if (stroked) {
      geometry.strokeColor = new scope.Color("black");
      geometry.strokeWidth = svgLength(paint["stroke-width"]);
      geometry.strokeCap = paint["stroke-linecap"] as paper.Path["strokeCap"];
      geometry.strokeJoin = paint["stroke-linejoin"] as paper.Path["strokeJoin"];
      geometry.miterLimit = Number(paint["stroke-miterlimit"]);
    }
    if (!cutter.bounds.intersects(stroked ? geometry.strokeBounds : geometry.bounds)) continue;
    if (stroked && paint["stroke-dasharray"] !== "none") throw unsupported();
    const fillCut = filled ? subtract(geometry, cutter) : null;
    const stroke = stroked ? strokeOutline(scope, geometry, geometry.strokeWidth, paint["stroke-linecap"], paint["stroke-linejoin"], geometry.miterLimit) : null;
    const strokeCut = stroke ? subtract(stroke, cutter) : null;
    if (!fillCut && !strokeCut) continue;
    if (element.hasAttribute("data-dartsnut-font")) throw new UnsafeVectorEdit("Use the Text tool or select and delete this text.");
    const fillInk = fillCut ? keepVectorInk(draft, paint.fill, geometry.bounds) : paint.fill;
    const strokeInk = strokeCut ? keepVectorInk(draft, paint.stroke, geometry.bounds) : paint.stroke;
    // An id reused by <use> or a paint server must not silently change a second object.
    if (element.id && Array.from(draft.root.querySelectorAll("[href], [*|href]")).some((node) => Array.from(node.attributes).some((attr) => attr.localName === "href" && attr.value === `#${element.id}`))) throw unsupported();
    const fillParts = fillCut && vectorParts(scope, fillCut);
    if (fillParts && fillParts.length <= 1 && !stroked && element.localName === "path") {
      element.setAttribute("d", fillParts[0] ?? "");
      if (fillInk !== paint.fill) {
        if (element.style.getPropertyValue("fill")) element.style.setProperty("fill", fillInk, element.style.getPropertyPriority("fill"));
        else element.setAttribute("fill", fillInk);
      }
      if (paint["fill-rule"] === "evenodd") {
        if (element.style.getPropertyValue("fill-rule")) element.style.setProperty("fill-rule", "nonzero", element.style.getPropertyPriority("fill-rule"));
        else element.setAttribute("fill-rule", "nonzero");
      }
      changed = true;
      continue;
    }
    const group = newVectorElement(draft, "g");
    for (const attr of Array.from(element.attributes)) if (!geometryAttribute.test(attr.name)) group.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
    group.append(...element.childNodes);
    const path = (d: string, fill: string, opacity: string, rule: string, keepStroke = false) => {
      const node = newVectorElement(draft, "path");
      node.setAttribute("d", d);
      node.setAttribute("fill", fill);
      node.setAttribute("fill-rule", rule);
      node.setAttribute("fill-opacity", opacity);
      if (!keepStroke) node.setAttribute("stroke", "none");
      group.append(node);
    };
    if (filled) for (const part of fillParts || [geometry.pathData]) path(part, fillInk, paint["fill-opacity"], fillCut ? "nonzero" : paint["fill-rule"]);
    if (strokeCut) for (const part of vectorParts(scope, strokeCut)) path(part, strokeInk, paint["stroke-opacity"], "nonzero");
    else if (stroked) path(geometry.pathData, "none", "1", "nonzero", true);
    element.replaceWith(group);
    changed = true;
  }
  return changed;
  }
  if (selected.length) {
    const roots = selected.map((index) => draft.root.children[index]);
    if (erase(objects.filter(({ element }) => roots.some((root) => root?.contains(element))))) return true;
  }
  return erase(objects);
}

const plainMarkAttributes = /^(?:d|x1|y1|x2|y2|transform|fill|fill-opacity|stroke|stroke-opacity|stroke-width|stroke-linecap|stroke-linejoin|data-dartsnut-mark)$/;

function mergeBrush(draft: VectorDocument, scope: paper.PaperScope, mark: paper.PathItem, colour: string) {
  const { colour: rgb, alpha } = splitInk(colour);
  for (const node of Array.from(draft.root.children).reverse()) {
    if (["defs", "metadata", "title", "desc"].includes(node.localName)) continue;
    if (!(node instanceof SVGPathElement) || node.getAttribute("data-dartsnut-mark") !== "brush"
      || node.getAttribute("fill") !== rgb || node.children.length
      || Array.from(node.attributes).some(({ name }) => !plainMarkAttributes.test(name))
      || node.getAttribute("stroke") !== "none" || Number(node.getAttribute("fill-opacity")) !== alpha) break;
    const transform = vectorTransform(node.getAttribute("transform") ?? "");
    if (!transform) break;
    const shape = shapePath(scope, node);
    shape.remove();
    const { a, b, c, d, e, f } = draft.toSource.multiply(transform);
    shape.transform(new scope.Matrix(a, b, c, d, e, f));
    if (!mark.bounds.intersects(shape.bounds) || !(mark.intersects(shape) || mark.contains(shape.bounds.center) || shape.contains(mark.bounds.center))) break;
    mark = mark.unite(shape, { insert: false });
    node.remove();
  }
  return mark;
}

function joinLine(draft: VectorDocument, scope: paper.PaperScope, line: paper.Path, width: number, stroke: VectorStyle["strokeInk"]) {
  const style = JSON.stringify(stroke);
  const targets: { node: Element; path: paper.Path }[] = [];
  for (const node of Array.from(draft.root.children).reverse()) {
    if (!(node instanceof SVGPathElement || node instanceof SVGLineElement) || node.children.length
      || Array.from(node.attributes).some(({ name }) => !plainMarkAttributes.test(name))
      || (node.localName === "path" && node.getAttribute("fill") !== "none")
      || JSON.stringify(readVectorInk(draft, node.getAttribute("stroke") ?? "none", node.getAttribute("stroke-opacity") ?? "1")) !== style
      || Number(node.getAttribute("stroke-width") ?? 1) !== width) continue;
    const transform = vectorTransform(node.getAttribute("transform") ?? "");
    if (!transform) continue;
    const path = shapePath(scope, node);
    path.remove();
    if (!(path instanceof scope.Path) || path.closed || path.segments.length < 2) continue;
    const { a, b, c, d, e, f } = draft.toSource.multiply(transform);
    path.transform(new scope.Matrix(a, b, c, d, e, f));
    targets.push({ node, path });
  }
  const nearest = (point: paper.Point) => {
    let choice: { node: Element; path: paper.Path; first: boolean } | undefined;
    let distance = Math.max(3, width / 2);
    for (const target of targets) for (const first of [true, false]) {
      const endpoint = first ? target.path.firstSegment.point : target.path.lastSegment.point;
      const delta = endpoint.getDistance(point);
      if (delta <= distance && (!choice || delta < distance)) {
        choice = { ...target, first };
        distance = delta;
      }
    }
    return choice;
  };
  const start = nearest(line.firstSegment.point), end = nearest(line.lastSegment.point);
  if (!start && !end) return line;
  if (start && start.first) start.path.reverse();
  if (start && end && start.node === end.node) {
    if (start.first !== end.first) {
      start.path.closed = true;
      start.node.remove();
      return start.path;
    }
    return line;
  }
  if (end && !end.first) end.path.reverse();
  const joined = new scope.Path({ insert: false });
  if (start) { joined.addSegments(start.path.segments.map((segment) => segment.clone())); start.node.remove(); }
  else joined.add(line.firstSegment.point);
  if (end) { joined.addSegments(end.path.segments.map((segment) => segment.clone())); end.node.remove(); }
  else joined.add(line.lastSegment.point);
  return joined;
}

/** Produce one immutable SVG revision, or null when the gesture made no change. */
export function applyVectorGesture(document: VectorDocument, scope: paper.PaperScope, gesture: Gesture, placement: VectorPlacement, selected: readonly number[] = []): VectorFile | null {
  if (document.hasActiveContent || document.root.hasAttribute("transform")) throw unsupported();
  scope.activate();
  const { tool, points, style, modifiers } = gesture;
  if (!points.length) return null;
  if (tool === "fill") {
    const hit = hitVector(vectorObjects(document, scope), scope, points[0]);
    if (!hit) return null;
    const ink = style.fillInk ?? style.fill;
    const at = typeof ink !== "string" && ink.kind === "radial"
      ? hit.object.toSource.inverse().transformPoint(snapVectorPoint(points[0], placement)) : hit.at;
    if (!hit.hole) return applyVectorSelectionStyle(document, [hit.object], { [hit.channel]: ink }, placement, at);
    if (!inkVisible(ink)) return null;
    const draft = copyVector(document);
    const ordinal = Array.from(document.root.querySelectorAll("*")).indexOf(hit.object.element);
    const ring = draft.root.querySelectorAll("*")[ordinal];
    const fill = newVectorElement(draft, "path");
    fill.setAttribute("d", hit.hole.pathData);
    fill.setAttribute("stroke", "none");
    const transform = ring.getAttribute("transform");
    if (transform) fill.setAttribute("transform", transform);
    const opacity = styleValue(ring as SVGElement, "opacity");
    if (opacity) fill.setAttribute("opacity", opacity);
    ring.before(fill);
    writeVectorInk(draft, fill, "fill", ink, hit.hole.bounds, undefined, at);
    return exportVector(draft, placement);
  }
  if (tool === "eraser") {
    const draft = copyVector(document);
    return eraseVector(draft, scope, points, style.eraserSize, selected) ? exportVector(draft, placement) : null;
  }
  const mark = createVectorMark(scope, tool, points, style, modifiers, placement.resolution);
  if (!mark) return null;
  const draft = copyVector(document);
  if (tool === "brush" && typeof mark.fill === "string") mark.geometry = mergeBrush(draft, scope, mark.geometry, mark.fill);
  if (tool === "line" && mark.geometry instanceof scope.Path) {
    mark.geometry = joinLine(draft, scope, mark.geometry, mark.strokeWidth, mark.stroke);
  }
  const node = newVectorElement(draft, "path");
  node.setAttribute("d", mark.geometry.pathData);
  if (tool === "brush" || tool === "line") node.setAttribute("data-dartsnut-mark", tool);
  writeVectorInk(draft, node, "fill", mark.fill, mark.geometry.bounds);
  writeVectorInk(draft, node, "stroke", mark.stroke, mark.geometry.bounds);
  writeVectorStrokeWidth(node, mark.strokeWidth);
  node.setAttribute("stroke-linecap", "round");
  node.setAttribute("stroke-linejoin", "round");
  setVectorTransform(node, draft.toSource.inverse());
  draft.root.append(node);
  const extent = mark.geometry.bounds.expand(inkVisible(mark.stroke) ? mark.strokeWidth : 0);
  return exportVector(draft, placement, extent);
}
