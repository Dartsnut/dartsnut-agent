import paper from "paper";
import { alphaInk, gradientGeometry, inkVisible, pixelInk, splitInk, type PaintBounds, type PaintInk, type PaintStop } from "./paintInk";
import { copyVector, exportVector, newVectorElement, UnsafeVectorEdit, type VectorDocument, type VectorPlacement } from "./vectorSvg";
import type { VectorObject } from "./vectorEdit";
import type { VectorPoint } from "./vectorGeometry";

type Channel = "fill" | "stroke";
export type VectorStylePatch = { fill?: PaintInk; stroke?: PaintInk; strokeWidth?: number };
const strokeWidth = "stroke-width";
const strokeOpacity = "stroke-opacity";
const hiddenStrokeOpacity = "data-dartsnut-stroke-opacity";
const inkMark = "data-dartsnut-paint";
let colourContext: CanvasRenderingContext2D | null | undefined;

function normalizedInk(value: string, alpha: number) {
  if (value === "none" || value === "transparent") return "none";
  if (/^#[\da-f]{6}$/i.test(value)) return alphaInk(value.toLowerCase(), alpha);
  if (colourContext === undefined) {
    const canvas = globalThis.document.createElement("canvas");
    canvas.width = canvas.height = 1;
    colourContext = canvas.getContext("2d");
  }
  if (!colourContext || !CSS.supports("color", value) || /^(currentcolor|inherit|initial|unset|revert)$/i.test(value) || /var\(/i.test(value)) return null;
  colourContext.fillStyle = value;
  const normalized = colourContext.fillStyle;
  if (normalized.startsWith("#")) return alphaInk(normalized, alpha);
  const parts = normalized.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/);
  return parts ? pixelInk([Number(parts[1]), Number(parts[2]), Number(parts[3]), Math.round(255 * alpha * Number(parts[4] ?? 1))]) : null;
}

const fraction = (value: string, fallback: number) => {
  const number = parseFloat(value);
  return Number.isFinite(number) ? number / (value.trim().endsWith("%") ? 100 : 1) : fallback;
};
const alphaValue = (value: string) => Math.min(1, Math.max(0, fraction(value, 1)));
const getStyle = (node: SVGElement, name: string) => node.style.getPropertyValue(name) || node.getAttribute(name) || "";
function property(node: SVGElement, name: string, value: string) {
  if (node.style.getPropertyValue(name)) node.style.setProperty(name, value, node.style.getPropertyPriority(name));
  else node.setAttribute(name, value);
}

function gradient(document: VectorDocument, value: string) {
  const id = /^url\(\s*(['"]?)#([\w:.-]+)\1\s*\)$/.exec(value)?.[2];
  const node = id && document.root.ownerDocument.getElementById(id);
  return node && node.namespaceURI === document.root.namespaceURI && (node.localName === "linearGradient" || node.localName === "radialGradient")
    ? node as unknown as SVGGradientElement : null;
}

function gradientChain(document: VectorDocument, node: SVGGradientElement) {
  const chain = [node];
  for (;;) {
    const link = node.getAttribute("href") ?? node.getAttributeNS("http://www.w3.org/1999/xlink", "href");
    const next = link && gradient(document, `url(${link})`);
    if (!next || chain.includes(next)) return chain;
    chain.push(next); node = next;
  }
}
const gradientAttribute = (chain: readonly SVGGradientElement[], name: string) => chain.find((node) => node.hasAttribute(name))?.getAttribute(name) ?? "";
function gradientKind(chain: readonly SVGGradientElement[]) {
  if (chain[0].localName === "radialGradient") return "radial";
  const dx = fraction(gradientAttribute(chain, "x2"), 1) - fraction(gradientAttribute(chain, "x1"), 0);
  const dy = fraction(gradientAttribute(chain, "y2"), 0) - fraction(gradientAttribute(chain, "y1"), 0);
  return Math.abs(dx) >= Math.abs(dy) ? "horizontal" : "vertical";
}

export function readVectorInk(document: VectorDocument, value: string, opacity: string): PaintInk | null {
  const alpha = alphaValue(opacity);
  const node = gradient(document, value);
  if (!node) return normalizedInk(value, alpha);
  const chain = gradientChain(document, node);
  const source = chain.find((item) => Array.from(item.children).some((child) => child.localName === "stop"));
  const stops: PaintStop[] = [];
  if (source) for (const child of source.children) {
    if (child.localName !== "stop") continue;
    const stop = child as SVGStopElement;
    const colour = normalizedInk(getStyle(stop, "stop-color") || "black", alpha * alphaValue(getStyle(stop, "stop-opacity")));
    if (colour === null) return null;
    const offset = Math.min(1, Math.max(stops.at(-1)?.offset ?? 0, fraction(stop.getAttribute("offset") ?? "", 0)));
    stops.push({ offset, colour });
  }
  if (stops.length < 2) return stops[0]?.colour ?? "none";
  return { kind: gradientKind(chain), stops };
}

function readInk(document: VectorDocument, { element, paint }: VectorObject, channel: Channel) {
  const value = paint[channel] === "currentColor" ? paint.color : paint[channel];
  return readVectorInk(document, value, (channel === "stroke" && element.getAttribute(hiddenStrokeOpacity)) || paint[`${channel}-opacity`]);
}

function addGradient(document: VectorDocument, paint: SVGGradientElement) {
  const xml = document.root.ownerDocument;
  let id = "paint-colour-1";
  for (let i = 2; xml.getElementById(id); i++) id = `paint-colour-${i}`;
  paint.id = id;
  paint.setAttribute(inkMark, "");
  let defs = Array.from(document.root.children).find((child) => child.localName === "defs");
  if (!defs) { defs = newVectorElement(document, "defs"); document.root.append(defs); }
  defs.append(paint);
  return `url(#${id})`;
}

const coordinates = ["gradientUnits", "gradientTransform", "spreadMethod", "x1", "x2", "y1", "y2", "cx", "cy", "r", "fx", "fy", "fr"];

export function writeVectorStrokeWidth(node: SVGElement, width: number, inheritedOpacity = "1") {
  property(node, strokeWidth, String(width));
  const held = node.getAttribute(hiddenStrokeOpacity);
  // Skia treats SVG width zero as a hairline. Suppress it without losing the outline's chosen opacity.
  if (width === 0 && held === null && getStyle(node, "stroke") !== "none") {
    node.setAttribute(hiddenStrokeOpacity, getStyle(node, strokeOpacity) || inheritedOpacity);
    property(node, strokeOpacity, "0");
  } else if (width > 0 && held !== null) {
    property(node, strokeOpacity, held);
    node.removeAttribute(hiddenStrokeOpacity);
  }
}

/** Write a paint server in the detached SVG; never inject any of its XML into the page. */
export function writeVectorInk(document: VectorDocument, node: SVGElement, channel: Channel, ink: PaintInk, bounds: PaintBounds, previous?: string, at?: VectorPoint) {
  const old = gradient(document, previous || getStyle(node, channel));
  const opacity = channel === "stroke" && node.hasAttribute(hiddenStrokeOpacity) ? hiddenStrokeOpacity : `${channel}-opacity`;
  if (typeof ink === "string") {
    const { colour, alpha } = splitInk(ink);
    property(node, channel, colour);
    property(node, opacity, String(colour === "none" ? 1 : alpha));
  } else {
    const paint = newVectorElement(document, ink.kind === "radial" ? "radialGradient" : "linearGradient");
    const chain = old && gradientChain(document, old);
    if (ink.kind === "radial" && at) {
      paint.setAttribute("gradientUnits", "userSpaceOnUse");
      const dx = Math.max(Math.abs(at.x - bounds.x), Math.abs(at.x - bounds.x - bounds.width));
      const dy = Math.max(Math.abs(at.y - bounds.y), Math.abs(at.y - bounds.y - bounds.height));
      for (const [name, value] of Object.entries({ cx: at.x, cy: at.y, r: Math.max(0.01, Math.hypot(dx, dy)) })) {
        paint.setAttribute(name, String(value));
      }
    } else if (chain && gradientKind(chain) === ink.kind) {
      for (const name of coordinates) {
        const value = gradientAttribute(chain, name);
        if (value) paint.setAttribute(name, value);
      }
    } else {
      paint.setAttribute("gradientUnits", "userSpaceOnUse");
      for (const [name, value] of Object.entries(gradientGeometry(ink.kind, bounds))) paint.setAttribute(name, String(value));
    }
    // CSS, canvas and SVG differ on interpolation through transparent black. Use the nearest visible stop's RGB for "none".
    let visible = ink.stops.map(({ colour }) => splitInk(colour)).find(({ alpha }) => alpha > 0)?.colour ?? "#000000";
    for (const stop of ink.stops) {
      const { colour, alpha } = splitInk(stop.colour);
      if (alpha > 0) visible = colour;
      const element = newVectorElement(document, "stop");
      element.setAttribute("offset", String(stop.offset));
      element.setAttribute("stop-color", colour === "none" ? visible : colour);
      element.setAttribute("stop-opacity", String(alpha));
      paint.append(element);
    }
    property(node, channel, addGradient(document, paint));
    property(node, opacity, "1");
  }
  if (old?.hasAttribute(inkMark) && ![document.root, ...document.root.querySelectorAll("*")].some((element) =>
    Array.from(element.attributes).some(({ value }) => value === `#${old.id}` || Array.from(value.matchAll(/url\(\s*(['"]?)#([\w:.-]+)\1\s*\)/g)).some((match) => match[2] === old.id)))) old.remove();
}

/** Keep object-box paints at their original coordinates when an eraser splits a shape. */
export function keepVectorInk(document: VectorDocument, value: string, bounds: PaintBounds): string {
  if (!/url\s*\(/i.test(value)) return value;
  const old = gradient(document, value);
  if (!old) throw new UnsafeVectorEdit("This operation may change an unsupported SVG paint server.");
  const chain = gradientChain(document, old);
  if (gradientAttribute(chain, "gradientUnits") === "userSpaceOnUse") return value;
  const copy = newVectorElement(document, old.localName === "radialGradient" ? "radialGradient" : "linearGradient");
  copy.setAttribute("href", `#${old.id}`);
  copy.setAttribute("gradientUnits", "userSpaceOnUse");
  const transform = gradientAttribute(chain, "gradientTransform");
  copy.setAttribute("gradientTransform", `matrix(${bounds.width} 0 0 ${bounds.height} ${bounds.x} ${bounds.y}) ${transform}`.trim());
  const defaults = old.localName === "radialGradient" ? { cx: 0.5, cy: 0.5, r: 0.5 } : { x1: 0, y1: 0, x2: 1, y2: 0 };
  for (const [name, fallback] of Object.entries(defaults)) copy.setAttribute(name, String(fraction(gradientAttribute(chain, name), fallback)));
  for (const name of ["fx", "fy", "fr"]) {
    const origin = gradientAttribute(chain, name);
    if (origin) copy.setAttribute(name, String(fraction(origin, 0)));
  }
  return addGradient(document, copy);
}

const equalInk = (a: PaintInk | null, b: PaintInk) => JSON.stringify(a) === JSON.stringify(b);

function strokeScale({ toSource: { a, b, c, d } }: VectorObject, resolution: number) {
  return Math.sqrt(Math.abs(a * d - b * c)) / resolution;
}

export function readVectorSelectionStyle(document: VectorDocument, objects: readonly VectorObject[], resolution: number) {
  if (!objects.length) return undefined;
  const first = objects[0];
  const fill = readInk(document, first, "fill"), stroke = readInk(document, first, "stroke");
  const widthOf = (object: VectorObject) => Number(object.paint[strokeWidth].replace(/px$/, "")) * strokeScale(object, resolution);
  const width = widthOf(first);
  return {
    fill: fill !== null && objects.every((object) => equalInk(readInk(document, object, "fill"), fill)) ? fill : null,
    stroke: stroke !== null && objects.every((object) => equalInk(readInk(document, object, "stroke"), stroke)) ? stroke : null,
    strokeWidth: Number.isFinite(width) && objects.every((object) => widthOf(object) === width) ? width : null,
  };
}

export function applyVectorSelectionStyle(document: VectorDocument, objects: readonly VectorObject[], patch: VectorStylePatch, placement: VectorPlacement, at?: VectorPoint) {
  if (!objects.length) return null;
  const draft = copyVector(document);
  let changed = false;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  const elements = objects.map(({ element }) => {
    let source: Element = element;
    const route: number[] = [];
    while (source !== document.root) {
      const parent = source.parentElement;
      if (!parent) throw new UnsafeVectorEdit("Select objects from the current appearance before editing their style.");
      route.push(Array.prototype.indexOf.call(parent.children, source));
      source = parent;
    }
    let node: Element = draft.root;
    for (let i = route.length - 1; i >= 0; i--) node = node.children[route[i]];
    return node as SVGElement;
  });
  for (const [i, object] of objects.entries()) {
    const element = elements[i];
    const width = Number(object.paint[strokeWidth].replace(/px$/, ""));
    const newWidth = patch.strokeWidth === undefined ? width : patch.strokeWidth / strokeScale(object, placement.resolution);
    if (patch.strokeWidth !== undefined && width !== newWidth) {
      writeVectorStrokeWidth(element, newWidth, object.paint[strokeOpacity]);
      changed = true;
    }
    for (const channel of ["fill", "stroke"] as const) {
      const ink = patch[channel];
      if (ink === undefined || (!(at && typeof ink !== "string" && ink.kind === "radial") && equalInk(readInk(document, object, channel), ink))) continue;
      writeVectorInk(draft, element, channel, ink, object.geometry.bounds, object.paint[channel], at);
      if (channel === "stroke" && newWidth === 0) writeVectorStrokeWidth(element, 0, object.paint[strokeOpacity]);
      changed = true;
    }
    const visible = patch.stroke !== undefined ? inkVisible(patch.stroke)
      : object.paint.stroke !== "none" && object.paint.stroke !== "transparent";
    if (newWidth > 0 && visible && (patch.stroke !== undefined || newWidth > width)) {
      const outline = object.geometry.clone({ insert: false });
      outline.strokeColor = new paper.Color("black");
      outline.strokeWidth = newWidth;
      outline.strokeJoin = object.paint["stroke-linejoin"] as typeof outline.strokeJoin;
      outline.strokeCap = object.paint["stroke-linecap"] as typeof outline.strokeCap;
      outline.miterLimit = Number(object.paint["stroke-miterlimit"]);
      const bounds = outline.strokeBounds;
      for (const point of [bounds.topLeft, bounds.topRight, bounds.bottomLeft, bounds.bottomRight]) {
        const { x, y } = object.toSource.transformPoint(point);
        left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
      }
    }
  }
  const extent = left === Infinity ? undefined : { x: left, y: top, width: right - left, height: bottom - top };
  return changed ? exportVector(draft, placement, extent) : null;
}
