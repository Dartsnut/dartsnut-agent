import { emulatorPanelPlacements } from "@dartsnut/emulator-protocol";
import { Hand, Minus, Plus, Scan } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { artworkImageUrl, type ScratchArtwork, type ScratchArtworkSource } from "./artwork";
import { decodeArtworkImage, intrinsicArtworkSize } from "./artworkImage";
import type { ScratchAppearance } from "./appearance";
import { presentedSvgUrl, svgPresentation, type SvgPresentation } from "./svgPresentation";
import { MAX_ZOOM, zoomAt, type Camera } from "./artworkCamera";

export type ArtworkSize = Readonly<{ width: number; height: number }>;

type Point = { x: number; y: number };
type Bounds = Point & ArtworkSize;

const HOME: Camera = { x: 0, y: 0, zoom: 1 };

export type ArtworkSurfaceView = Readonly<{
  toolbarHost: HTMLElement | null;
  toSource: (clientX: number, clientY: number) => Point | null;
  workBounds: Bounds;
}>;

/** Source space has its origin at the top left and y increases downwards. */
export type ArtworkSurface = Readonly<{
  appearance: ScratchAppearance;
  source: ScratchArtworkSource;
  imageUrl: string;
  presentation?: SvgPresentation;
  sourceSize: ArtworkSize;
  rotationCenter: Point;
  view?: ArtworkSurfaceView;
  /** A prior image is still displayed while the next committed revision decodes. */
  reading?: boolean;
}>;

type SourceState =
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "ready"; source: ScratchArtworkSource; imageUrl: string; presentation?: SvgPresentation };

const presentations = new WeakMap<ScratchArtworkSource, Promise<SvgPresentation | undefined>>();

function useArtworkSource(artwork: ScratchArtwork | null, memberName: string | null, visible = true): SourceState {
  const [loaded, setLoaded] = useState<{ memberName: string; artwork: ScratchArtwork; state: SourceState }>();
  useEffect(() => {
    if (!memberName || !artwork || !visible) return;
    let current = true;
    void artwork.read(memberName).then(async (source) => {
      let pending = presentations.get(source);
      if (!pending) {
        pending = svgPresentation(source, artwork.read).catch((error: unknown) => { presentations.delete(source); throw error; });
        presentations.set(source, pending);
      }
      const presentation = await pending;
      return { status: "ready" as const, source, presentation, imageUrl: presentation ? presentedSvgUrl(presentation.root) : artworkImageUrl(source) };
    }).then(
      (state) => { if (current) setLoaded({ memberName, artwork, state }); },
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

export function ArtworkViewport({ artwork, appearance, artboard, renderArtwork }: {
  artwork: ScratchArtwork | null;
  appearance?: ScratchAppearance;
  artboard: ArtworkSize;
  /** Replace the image layer, not the pane. The slot stays in the same source-space box. */
  renderArtwork?: (surface: ArtworkSurface) => ReactNode;
}) {
  const state = useArtworkSource(artwork, appearance?.memberName ?? null);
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

  const [previous, setPrevious] = useState<ArtworkSurface>();
  const sourceSize = size?.url === url ? size.dimensions : undefined;
  const decoded = appearance && state.status === "ready" && sourceSize ? {
    appearance,
    source: state.source,
    imageUrl: state.imageUrl,
    presentation: state.presentation,
    sourceSize,
    rotationCenter: {
      x: appearance.rotationCenterX ?? sourceSize.width / 2,
      y: appearance.rotationCenterY ?? sourceSize.height / 2,
    },
  } satisfies ArtworkSurface : null;
  const sameEntry = previous?.appearance.name === appearance?.name && previous?.appearance.index === appearance?.index;
  const surface = decoded ?? (previous && sameEntry && state.status !== "failed" && sourceSize !== null ? { ...previous, reading: true } : null);
  useEffect(() => {
    if (decoded && (previous?.source !== decoded.source || previous.appearance !== decoded.appearance)) setPrevious(decoded);
  }, [decoded, previous]);

  return <ArtworkPlane surface={surface} artboard={artboard} renderArtwork={renderArtwork} status={
    !appearance ? "Create an appearance to view its artwork." : state.status === "failed" ? state.message : sourceSize === null ? "This artwork could not be displayed." : "Loading artwork…"
  } />;
}

function ArtworkPlane({ surface, artboard, renderArtwork, status }: {
  surface: ArtworkSurface | null;
  artboard: ArtworkSize;
  renderArtwork?: (surface: ArtworkSurface) => ReactNode;
  status: string;
}) {
  const well = useRef<HTMLDivElement>(null);
  const [wellSize, setWellSize] = useState<ArtworkSize>({ width: 0, height: 0 });
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null);
  const [camera, setCamera] = useState(HOME);
  const [panMode, setPanMode] = useState(false);
  const [panning, setPanning] = useState(false);
  const pan = useRef<{ id: number; x: number; y: number }>();
  const { width, height } = wellSize;
  const ready = Boolean(surface && width && height);
  const density = surface?.appearance.bitmapResolution ?? 1;
  const fitZoom = surface && ready ? Math.min(
    1,
    Math.max(1, width - 32) * density / surface.sourceSize.width,
    Math.max(1, height - 32) * density / surface.sourceSize.height,
  ) : 1;
  // Even an image too large for the standard zoom range can be framed on request.
  const minZoom = Math.min(camera.zoom, fitZoom, 1 / 32);

  useLayoutEffect(() => {
    const node = well.current!;
    const measure = () => {
      const { width, height } = node.getBoundingClientRect();
      setWellSize({ width, height });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!ready) return;
    const node = well.current!;
    const wheel = (event: WheelEvent) => {
      if (!event.deltaY) return;
      event.preventDefault();
      if (pan.current) return;
      const rect = node.getBoundingClientRect();
      const anchor = { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 };
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
      const amount = 2 ** (Math.max(-300, Math.min(300, -event.deltaY * unit)) / 300);
      setCamera((current) => zoomAt(current, amount, anchor, minZoom));
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, [ready, minZoom]);

  function zoom(amount: number) {
    setCamera((current) => zoomAt(current, amount, { x: 0, y: 0 }, minZoom));
  }

  function frameArtwork() {
    if (!surface) return;
    setCamera({
      zoom: fitZoom,
      x: (surface.rotationCenter.x - surface.sourceSize.width / 2) * fitZoom / density,
      y: (surface.rotationCenter.y - surface.sourceSize.height / 2) * fitZoom / density,
    });
  }

  function startPan(event: PointerEvent<HTMLDivElement>) {
    if (!ready || !event.isPrimary || (event.button !== 1 && !(panMode && event.button === 0))) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    pan.current = { id: event.pointerId, x: event.clientX - camera.x, y: event.clientY - camera.y };
    setPanning(true);
  }

  function movePan(event: PointerEvent<HTMLDivElement>) {
    const drag = pan.current;
    if (drag?.id !== event.pointerId) return;
    const x = event.clientX - drag.x;
    const y = event.clientY - drag.y;
    setCamera((current) => ({ ...current, x, y }));
  }

  function endPan(event: PointerEvent<HTMLDivElement>) {
    if (pan.current?.id !== event.pointerId) return;
    pan.current = undefined;
    setPanning(false);
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (!ready || event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) return;
    switch (event.key) {
      case "+": case "=": zoom(2); break;
      case "-": zoom(0.5); break;
      case "0": setCamera(HOME); break;
      case "ArrowLeft": setCamera((current) => ({ ...current, x: current.x + 24 })); break;
      case "ArrowRight": setCamera((current) => ({ ...current, x: current.x - 24 })); break;
      case "ArrowUp": setCamera((current) => ({ ...current, y: current.y + 24 })); break;
      case "ArrowDown": setCamera((current) => ({ ...current, y: current.y - 24 })); break;
      default: return;
    }
    event.preventDefault();
  }

  const scale = camera.zoom / density;
  const sourceLeft = camera.x - (surface?.rotationCenter.x ?? 0) * scale;
  const sourceTop = camera.y - (surface?.rotationCenter.y ?? 0) * scale;
  const view: ArtworkSurfaceView = {
    toolbarHost,
    toSource(clientX, clientY) {
      const rect = well.current?.getBoundingClientRect();
      return rect?.width && rect.height ? {
        x: (clientX - rect.left - rect.width / 2 - sourceLeft) / scale,
        y: (clientY - rect.top - rect.height / 2 - sourceTop) / scale,
      } : null;
    },
    workBounds: { x: (-width / 2 - sourceLeft) / scale, y: (-height / 2 - sourceTop) / scale, width: width / scale, height: height / scale },
  };

  const panels = emulatorPanelPlacements(artboard.width, artboard.height);
  const bottom = panels.length === 2 ? panels[1].sourceRect : null;
  const bottomRight = bottom ? bottom.x + bottom.width : 0;
  function guideStyle({ x, y, width, height }: Bounds) {
    return {
      left: camera.x + (x - artboard.width / 2) * camera.zoom,
      top: camera.y + (y - artboard.height / 2) * camera.zoom,
      width: width * camera.zoom,
      height: height * camera.zoom,
    };
  }
  const bitmap = surface && surface.source.dataFormat !== "svg";
  const zoomPercent = Number((camera.zoom * 100).toPrecision(3));

  return (
    <section className="sb-art__view" aria-label="Artwork viewport">
      <div ref={setToolbarHost} className="sb-art__tools" />
      {surface && <div className="sb-art__nav" role="group" aria-label="Artwork navigation">
        <button type="button" className="sb-art__button" aria-label="Pan artwork" title="Pan artwork (or middle-button drag)" aria-pressed={panMode} onClick={() => setPanMode(!panMode)}><Hand size={16} aria-hidden /></button>
        <button type="button" className="sb-art__button" aria-label="Zoom out" title="Zoom out" disabled={camera.zoom <= minZoom} onClick={() => zoom(0.5)}><Minus size={16} aria-hidden /></button>
        <button type="button" className="sb-art__button sb-art__zoom" aria-label="Reset artwork view" aria-description={`${zoomPercent}% zoom`} title="Reset artwork view (0)" onClick={() => setCamera(HOME)}>{zoomPercent}%</button>
        <button type="button" className="sb-art__button" aria-label="Zoom in" title="Zoom in" disabled={camera.zoom >= MAX_ZOOM} onClick={() => zoom(2)}><Plus size={16} aria-hidden /></button>
        <button type="button" className="sb-art__button" aria-label="Frame artwork" title="Frame artwork" onClick={frameArtwork}><Scan size={16} aria-hidden /></button>
      </div>}
      <div ref={well} className={`sb-art__well${panning ? " sb-art__well--panning" : panMode ? " sb-art__well--pan" : ""}`}
        role="region" aria-label="Artwork work area" aria-description="Use the arrow keys to pan, plus and minus to zoom, and zero to reset."
        tabIndex={surface ? 0 : undefined} onKeyDown={navigate}
        onPointerDownCapture={startPan} onPointerMove={movePan} onPointerUp={endPan}
        onPointerCancel={endPan} onLostPointerCapture={endPan}>
        {surface && ready && <div className="sb-art__projection">
          <div className={`sb-art__layer sb-art__checker${bitmap ? " sb-art__layer--bitmap" : ""}`} style={{
            width: surface.sourceSize.width,
            height: surface.sourceSize.height,
            transform: `translate(${sourceLeft}px, ${sourceTop}px) scale(${scale})`,
          }}>
            {renderArtwork ? renderArtwork({ ...surface, view }) : <img src={surface.imageUrl} alt={surface.appearance.name} draggable={false} />}
          </div>
          {panels.map(({ id, sourceRect }) => (
            <span key={id} className={`sb-art__guide sb-art__guide--${id === "secondary" ? "bottom" : "main"}`} aria-hidden style={guideStyle(sourceRect)} />
          ))}
          {bottom && <span className="sb-art__guide sb-art__guide--hidden" aria-hidden style={guideStyle({
            x: bottomRight, y: bottom.y, width: artboard.width - bottomRight, height: bottom.height,
          })} />}
          <span className="sb-art__pivot" aria-hidden style={{ left: camera.x, top: camera.y }} />
        </div>}
        {!surface && <p role="status">{status}</p>}
      </div>
      {surface && <footer className="sb-art__readout">
        <span>{bitmap ? "Bitmap" : "Vector"} · {surface.sourceSize.width} × {surface.sourceSize.height}</span>
        <span>Rotation centre: {surface.rotationCenter.x}, {surface.rotationCenter.y}</span>
        <div className="sb-art__guide-legend" aria-label="Stage guides">
          {panels.map(({ id, sourceRect }) => <span key={id}>
            {id === "secondary" ? "Bottom panel" : sourceRect.height === 64 ? "Upper main panel" : "Main panel"} {sourceRect.width} × {sourceRect.height}
          </span>)}
          {bottom && <span className="sb-art__guide-key--hidden">Hidden on device</span>}
        </div>
      </footer>}
    </section>
  );
}
