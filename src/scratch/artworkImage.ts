import type { ScratchArtworkSource } from "./artwork";

export async function decodeArtworkImage(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
    if (image.naturalWidth && image.naturalHeight) return image;
  } catch {
    // All decoders use the same user-facing error.
  }
  throw new Error("This artwork could not be displayed.");
}

const unitPixels: Record<string, number> = { "": 1, px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, pt: 96 / 72, pc: 16 };

function svgLength(raw: string | null): number | undefined {
  const length = raw?.trim().match(/^(\+?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|in|cm|mm|q|pt|pc)?$/i);
  if (!length) return;
  const value = Number(length[1]) * unitPixels[length[2]?.toLowerCase() ?? ""];
  return value > 0 && Number.isFinite(value) ? value : undefined;
}

/** A viewBox-only SVG has authored bounds even when <img> reports a default CSS size. */
export function intrinsicArtworkSize(source: ScratchArtworkSource, image: HTMLImageElement) {
  if (source.dataFormat === "svg") {
    const xml = new TextDecoder().decode(Uint8Array.from(atob(source.bytesBase64), (character) => character.charCodeAt(0)));
    const svg = new DOMParser().parseFromString(xml, "image/svg+xml").documentElement;
    const width = svgLength(svg.getAttribute("width"));
    const height = svgLength(svg.getAttribute("height"));
    const viewBox = svg.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number);
    if (viewBox?.length === 4 && viewBox.every(Number.isFinite) && viewBox[2] > 0 && viewBox[3] > 0) {
      const [, , viewWidth, viewHeight] = viewBox;
      return { width: width ?? (height ? height * viewWidth / viewHeight : viewWidth), height: height ?? (width ? width * viewHeight / viewWidth : viewHeight) };
    }
    return { width: width ?? image.naturalWidth, height: height ?? image.naturalHeight };
  }
  return { width: image.naturalWidth, height: image.naturalHeight };
}
