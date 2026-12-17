import { bytesToBase64, readLocalScratchFile } from "./assetImport";
import { artworkImageUrl, isArtworkFormat, type ScratchArtwork } from "./artwork";
import { decodeArtworkImage, intrinsicArtworkSize } from "./artworkImage";
import type { ScratchAppearance } from "./appearance";
import type { ScratchAssetAddition } from "./editorSession";
import { parseTarget } from "./manifestJson";

export type PrepareScratchSpriteResult =
  | { ok: true; targetJson: string; additions: ScratchAssetAddition[] }
  | { ok: false; reason: string; message: string };
export type PrepareScratchSprite = (payload: { bytesBase64: string }) => Promise<PrepareScratchSpriteResult>;

export type ExportScratchArtworkResult = { saved: boolean };

export type ExportScratchArtwork = (payload: {
  name: string;
  dataFormat: "svg" | "png";
  bytesBase64: string;
}) => Promise<ExportScratchArtworkResult>;

/** Validate every referenced image before the single authored edit. */
export async function prepareLocalSprite(file: File, prepare: PrepareScratchSprite) {
  const result = await prepare({ bytesBase64: bytesToBase64(await readLocalScratchFile(file)) });
  if (!result.ok) throw new Error(result.message || result.reason);
  const target = parseTarget(result.targetJson) as Record<string, unknown> & {
    costumes: Array<{ md5ext: string; dataFormat: string; bitmapResolution?: number; rotationCenterX?: number; rotationCenterY?: number }>;
  };
  const additions = new Map(result.additions.map((addition) => [addition.name, addition.bytesBase64]));
  const sizes = new Map<string, { width: number; height: number }>();
  for (const costume of target.costumes) {
    const { md5ext, dataFormat } = costume;
    let size = sizes.get(md5ext);
    if (!size) {
      const bytesBase64 = additions.get(md5ext);
      if (!bytesBase64 || !isArtworkFormat(dataFormat)) throw new Error("Sprite costume bytes are missing or invalid.");
      const source = { bytesBase64, dataFormat };
      size = intrinsicArtworkSize(source, await decodeArtworkImage(artworkImageUrl(source)));
      sizes.set(md5ext, size);
    }
    costume.bitmapResolution ??= 1;
    costume.rotationCenterX ??= size.width / 2;
    costume.rotationCenterY ??= size.height / 2;
  }
  return { target, additions: result.additions };
}

export async function exportAppearance(artwork: ScratchArtwork, appearance: ScratchAppearance, save: ExportScratchArtwork) {
  if (!appearance.memberName) throw new Error("This appearance has no artwork file.");
  const source = await artwork.read(appearance.memberName);
  const name = appearance.name;
  if (source.dataFormat === "svg" || source.dataFormat === "png") {
    return save({ name, dataFormat: source.dataFormat, bytesBase64: source.bytesBase64 });
  }
  const image = await decodeArtworkImage(artworkImageUrl(source));
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not create a PNG image.");
  context.drawImage(image, 0, 0);
  const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!png) throw new Error("Could not encode the artwork as PNG.");
  return save({ name, dataFormat: "png", bytesBase64: bytesToBase64(new Uint8Array(await png.arrayBuffer())) });
}
