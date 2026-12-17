import { bytesToBase64 } from "./assetImport";
import type { ScratchArtwork } from "./artwork";
import { decodeArtworkImage } from "./artworkImage";
import type { ArtworkSurface } from "./ArtworkViewport";
import { createBitmapFrame, decodeBitmap, encodeBitmapPng } from "./bitmapPaint";
import { copyVector, svgText, type VectorDocument } from "./vectorSvg";

function missingImages(root: SVGSVGElement) {
  return Array.from(root.getElementsByTagNameNS(root.namespaceURI, "image")).filter((node) => {
    const href = node.getAttribute("href") ?? node.getAttributeNS("http://www.w3.org/1999/xlink", "href");
    return !/^(?:#|data:)/i.test(href?.trim() ?? "");
  });
}

function rasterSource(imageUrl: string, vector: VectorDocument | undefined) {
  if (!vector || missingImages(vector.root).length === 0) return imageUrl;
  // Do not bake the browser's broken-image icon into the converted artwork.
  const { root } = copyVector(vector);
  for (const image of missingImages(root)) image.remove();
  return `data:image/svg+xml,${encodeURIComponent(svgText(root))}`;
}

export function convertArtwork(artwork: ScratchArtwork, surface: ArtworkSurface, vector?: VectorDocument): Promise<boolean> {
  const { appearance, source, sourceSize, rotationCenter, imageUrl } = surface;
  const density = appearance.bitmapResolution;
  if (source.dataFormat === "svg") {
    const width = sourceSize.width / density;
    const height = sourceSize.height / density;
    return artwork.replace(appearance, {
      fileName: `${appearance.name}.png`,
      placement: { bitmapResolution: 1, rotationCenterX: rotationCenter.x / density, rotationCenterY: rotationCenter.y / density },
      bytes: async () => {
        const w = Math.ceil(width), h = Math.ceil(height);
        // Refuse rather than cropping an asset that cannot fit a WebKit canvas.
        if (w > 16_384 || h > 16_384 || w * h > 16_777_216) throw new Error("This artwork is too large to convert without cropping it.");
        // Decode in image mode: SVG scripts and external references are disabled.
        const image = await decodeArtworkImage(rasterSource(imageUrl, vector));
        const frame = createBitmapFrame({ x: 0, y: 0, width: w, height: h });
        frame.context.imageSmoothingEnabled = true;
        frame.context.drawImage(image, 0, 0, width, height);
        return encodeBitmapPng(frame);
      },
    });
  }
  return artwork.replace(appearance, {
    fileName: `${appearance.name}.svg`,
    placement: { bitmapResolution: density, rotationCenterX: rotationCenter.x, rotationCenterY: rotationCenter.y },
    bytes: async () => {
      const { width, height } = sourceSize;
      // Preserve actual PNG bytes; other formats are decoded as pixels before embedding.
      const png = source.dataFormat === "png" && source.bytesBase64.startsWith("iVBORw0KGgo") && !/[^A-Za-z0-9+/=]/.test(source.bytesBase64)
        ? source.bytesBase64 : bytesToBase64(await encodeBitmapPng(await decodeBitmap(surface)));
      return new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><image x="0" y="0" width="${width}" height="${height}" preserveAspectRatio="none" href="data:image/png;base64,${png}"/></svg>`);
    },
  });
}
