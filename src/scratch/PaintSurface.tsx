import type { ScratchArtwork } from "./artwork";
import type { ArtworkSurface } from "./ArtworkViewport";
import { BitmapSurface } from "./BitmapSurface";
import { VectorPaint } from "./VectorPaint";

export function PaintSurface({ surface, artwork, disabled, targetName }: { surface: ArtworkSurface; artwork: ScratchArtwork; disabled?: boolean; targetName?: string }) {
  const { appearance, source } = surface;
  if (source.dataFormat === "svg") return <VectorPaint surface={surface} artwork={artwork} targetName={targetName} disabled={disabled} />;
  return <BitmapSurface key={JSON.stringify([appearance.index, appearance.name, appearance.memberName])} surface={surface} artwork={artwork} disabled={disabled || surface.reading} />;
}
