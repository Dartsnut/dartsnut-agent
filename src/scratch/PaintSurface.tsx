import type { ScratchArtwork } from "./artwork";
import type { ArtworkSurface } from "./ArtworkViewport";
import { BitmapSurface } from "./BitmapSurface";

export function PaintSurface({ surface, artwork, disabled }: { surface: ArtworkSurface; artwork: ScratchArtwork; disabled?: boolean; targetName?: string }) {
  const { appearance, source, imageUrl } = surface;
  if (source.dataFormat === "svg") return <img src={imageUrl} alt={appearance.name} draggable={false} />;
  return <BitmapSurface key={JSON.stringify([appearance.index, appearance.name, appearance.memberName])} surface={surface} artwork={artwork} disabled={disabled || surface.reading} />;
}
