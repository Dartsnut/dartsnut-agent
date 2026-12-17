import type { ScratchArtwork } from "./artwork";
import { decodeArtworkImage } from "./artworkImage";
import { createBitmapFrame, type BitmapFrame } from "./bitmapPaint";
import type { VectorClipboard } from "./vectorArrangement";
import { presentedSvgUrl, renderSvg } from "./svgPresentation";
import type { VectorDocument } from "./vectorSvg";

export type PaintClipboard = { kind: "bitmap"; frame: BitmapFrame; resolution: number }
  | { kind: "vector"; clip: VectorClipboard; count: number };
export const paintClipboard = new WeakMap<ScratchArtwork, PaintClipboard>();

export async function rasterizeClipboard(clip: VectorClipboard, resolution: number, read: ScratchArtwork["read"]) {
  const { x, y, width, height } = clip.bounds;
  const scale = resolution / clip.placement.resolution;
  const output = createBitmapFrame({ x: 0, y: 0, width: Math.max(1, Math.ceil(width * scale)), height: Math.max(1, Math.ceil(height * scale)) });
  const namespace = "http://www.w3.org/2000/svg";
  const xml = document.implementation.createDocument(namespace, "svg");
  const root = xml.documentElement as unknown as SVGSVGElement;
  const defs = xml.createElementNS(namespace, "defs");
  for (const dependency of clip.dependencies) defs.append(xml.importNode(dependency, true));
  root.append(defs, ...clip.nodes.map((node) => xml.importNode(node, true)));
  root.setAttribute("viewBox", `${x} ${y} ${Math.max(1, width)} ${Math.max(1, height)}`);
  root.setAttribute("width", String(output.bounds.width));
  root.setAttribute("height", String(output.bounds.height));
  root.setAttribute("preserveAspectRatio", "none");
  await renderSvg(root, read);
  const image = await decodeArtworkImage(presentedSvgUrl(root));
  output.context.drawImage(image, 0, 0, width * scale, height * scale);
  return output;
}

export function bitmapClipboard(document: VectorDocument, frame: BitmapFrame, resolution: number): VectorClipboard {
  const { width, height } = frame.bounds;
  const image = document.root.ownerDocument.createElementNS(document.root.namespaceURI, "image") as SVGImageElement;
  image.setAttribute("width", String(width));
  image.setAttribute("height", String(height));
  image.setAttribute("preserveAspectRatio", "none");
  image.setAttribute("href", frame.canvas.toDataURL("image/png"));
  return {
    nodes: [image], dependencies: [], bounds: { x: 0, y: 0, width, height },
    placement: { pivot: { x: width / 2, y: height / 2 }, resolution },
  };
}
