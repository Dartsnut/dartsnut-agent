import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { artworkImageUrl, type ScratchArtwork, type ScratchArtworkSource } from "./artwork";
import { decodeArtworkImage, intrinsicArtworkSize } from "./artworkImage";
import type { ScratchAppearance } from "./appearance";

export type ArtworkSize = Readonly<{ width: number; height: number }>;

export type ArtworkSurfaceView = Readonly<{
  toolbarHost: HTMLElement | null;
  toSource: (clientX: number, clientY: number) => { x: number; y: number } | null;
  workBounds: { x: number; y: number; width: number; height: number };
}>;

/** Source space has its origin at the top left and y increases downwards. */
export type ArtworkSurface = Readonly<{
  appearance: ScratchAppearance;
  source: ScratchArtworkSource;
  imageUrl: string;
  sourceSize: ArtworkSize;
  rotationCenter: { x: number; y: number };
  view?: ArtworkSurfaceView;
  /** A prior image is still displayed while the next committed revision decodes. */
  reading?: boolean;
}>;

type SourceState =
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "ready"; source: ScratchArtworkSource; imageUrl: string };

function useArtworkSource(artwork: ScratchArtwork | null, memberName: string | null, visible = true): SourceState {
  const [loaded, setLoaded] = useState<{ memberName: string; artwork: ScratchArtwork; state: SourceState }>();
  useEffect(() => {
    if (!memberName || !artwork || !visible) return;
    let current = true;
    void artwork.read(memberName).then(
      (source) => { if (current) setLoaded({ memberName, artwork, state: { status: "ready", source, imageUrl: artworkImageUrl(source) } }); },
      (error: unknown) => { if (current) setLoaded({ memberName, artwork, state: { status: "failed", message: error instanceof Error ? error.message : String(error) } }); },
    );
    return () => { current = false; };
  }, [artwork, memberName, visible]);
  if (!memberName) return { status: "failed", message: "This appearance has no artwork file." };
  if (!artwork) return { status: "failed", message: "Artwork is unavailable." };
  return loaded && loaded.memberName === memberName && loaded.artwork === artwork ? loaded.state : { status: "loading" };
}

export function ArtworkThumbnail({ artwork, appearance }: { artwork: ScratchArtwork | null; appearance: ScratchAppearance }) {
  const [thumbnail, setThumbnail] = useState<HTMLSpanElement | null>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!thumbnail || visible) return;
    const observer = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) setVisible(true); });
    observer.observe(thumbnail);
    return () => observer.disconnect();
  }, [thumbnail, visible]);
  const state = useArtworkSource(artwork, appearance.memberName, visible);
  const [brokenUrl, setBrokenUrl] = useState<string>();
  return (
    <span ref={setThumbnail} className="sb-art__thumb sb-art__checker" aria-hidden="true">
      {state.status === "ready" && state.imageUrl !== brokenUrl
        ? <img src={state.imageUrl} alt="" draggable={false} onError={() => setBrokenUrl(state.imageUrl)} />
        : state.status === "failed" || brokenUrl ? <span>—</span> : null}
    </span>
  );
}

export function ArtworkViewport({ artwork, appearance, renderArtwork }: {
  artwork: ScratchArtwork | null;
  appearance?: ScratchAppearance;
  /** Replace the image layer, not the pane. The slot stays in the same source-space box. */
  renderArtwork?: (surface: ArtworkSurface) => ReactNode;
}) {
  const state = useArtworkSource(artwork, appearance?.memberName ?? null);
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null);
  const well = useRef<HTMLDivElement>(null);
  const [previous, setPrevious] = useState<ArtworkSurface | null>(null);
  const url = state.status === "ready" ? state.imageUrl : null;
  const [size, setSize] = useState<{ url: string; dimensions: ArtworkSize | null }>();
  useEffect(() => {
    if (state.status !== "ready") return;
    let current = true;
    const { source, imageUrl } = state;
    void decodeArtworkImage(imageUrl).then(
      (image) => { if (current) setSize({ url: imageUrl, dimensions: intrinsicArtworkSize(source, image) }); },
      () => { if (current) setSize({ url: imageUrl, dimensions: null }); },
    );
    return () => { current = false; };
  }, [state]);

  const sourceSize = size?.url === url ? size.dimensions : undefined;
  const decoded = appearance && state.status === "ready" && sourceSize ? {
    appearance,
    source: state.source,
    imageUrl: state.imageUrl,
    sourceSize,
    rotationCenter: {
      x: appearance.rotationCenterX ?? sourceSize.width / 2,
      y: appearance.rotationCenterY ?? sourceSize.height / 2,
    },
  } satisfies ArtworkSurface : null;
  const sameEntry = previous?.appearance.name === appearance?.name && previous?.appearance.index === appearance?.index;
  const surface = decoded ?? (previous && sameEntry && state.status !== "failed" && sourceSize !== null ? { ...previous, reading: true } : null);
  useEffect(() => {
    if (decoded && (previous?.source !== decoded.source || !sameEntry)) setPrevious(decoded);
  }, [decoded, previous, sameEntry]);

  return (
    <section className="sb-art__view" aria-label="Artwork viewport">
      {renderArtwork ? <div ref={setToolbarHost} /> : null}
      <div className="sb-art__well" ref={well}>
        {surface ? <ArtworkPlane surface={surface} renderArtwork={renderArtwork} well={well} toolbarHost={toolbarHost} /> : <p role="status">{
          !appearance ? "Create an appearance to view its artwork." : state.status === "failed" ? state.message : sourceSize === null ? "This artwork could not be displayed." : "Loading artwork…"
        }</p>}
      </div>
      {surface ? <footer className="sb-art__readout">
        <span>{surface.source.dataFormat === "svg" ? "Vector" : "Bitmap"} · {surface.sourceSize.width} × {surface.sourceSize.height}</span>
        <span>Rotation centre: {surface.rotationCenter.x}, {surface.rotationCenter.y}</span>
      </footer> : null}
    </section>
  );
}

function ArtworkPlane({ surface, renderArtwork, well, toolbarHost }: {
  surface: ArtworkSurface;
  renderArtwork?: (surface: ArtworkSurface) => ReactNode;
  well: { current: HTMLDivElement | null };
  toolbarHost: HTMLElement | null;
}) {
  const { appearance, sourceSize: { width, height }, rotationCenter: { x, y } } = surface;
  const sourceAnchor = useRef<HTMLDivElement>(null);
  const [workBounds, setWorkBounds] = useState({ x: 0, y: 0, width, height });
  const toSource = useCallback((clientX: number, clientY: number) => {
    const rect = sourceAnchor.current?.getBoundingClientRect();
    return rect?.width && rect.height ? { x: (clientX - rect.left) * width / rect.width, y: (clientY - rect.top) * height / rect.height } : null;
  }, [width, height]);
  useLayoutEffect(() => {
    const source = sourceAnchor.current, viewport = well.current;
    if (!source || !viewport || !renderArtwork) return;
    const project = () => {
      const rect = viewport.getBoundingClientRect();
      const start = toSource(rect.left, rect.top), end = toSource(rect.right, rect.bottom);
      if (start && end) setWorkBounds({ ...start, width: end.x - start.x, height: end.y - start.y });
    };
    project();
    const observer = new ResizeObserver(project);
    observer.observe(viewport);
    observer.observe(source);
    return () => observer.disconnect();
  }, [well, toSource, Boolean(renderArtwork), x, y]);
  const left = Math.min(0, x);
  const top = Math.min(0, y);
  const viewWidth = Math.max(width, x) - left;
  const viewHeight = Math.max(height, y) - top;
  return (
    <div className="sb-art__plane" style={{ "--art-ratio": viewWidth / viewHeight } as CSSProperties}>
      <div ref={sourceAnchor} className="sb-art__layer sb-art__checker" style={{ left: `${-left / viewWidth * 100}%`, top: `${-top / viewHeight * 100}%`, width: `${width / viewWidth * 100}%`, height: `${height / viewHeight * 100}%` }}>
        {renderArtwork ? renderArtwork({ ...surface, view: { toolbarHost, toSource, workBounds } }) : <img src={surface.imageUrl} alt={appearance.name} draggable={false} />}
      </div>
      <span className="sb-art__pivot" aria-hidden="true" style={{ left: `${(x - left) / viewWidth * 100}%`, top: `${(y - top) / viewHeight * 100}%` }} />
    </div>
  );
}
