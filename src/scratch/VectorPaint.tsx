import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import type paper from "paper";
import { ArtworkConversion } from "./ArtworkConversion";
import { PaintTextControls, usePaintText, type PaintTextAccept } from "./PaintTextControls";
import type { ArtworkSurface } from "./ArtworkViewport";
import type { ScratchArtwork } from "./artwork";
import { applyVectorGesture } from "./vectorEdit";
import { geometryScope, lineEnds, markBounds, snapVectorPoint, type VectorModifiers, type VectorPoint, type VectorStyle, type VectorTool } from "./vectorGeometry";
import { readVector, simplifiedVector, UnsafeVectorEdit, type VectorFile } from "./vectorSvg";
import { VectorPathReshape } from "./VectorPathReshape";
import { useVectorSelection, vectorSelectionIndices } from "./VectorSelection";
import { VectorTools, type VectorMode } from "./VectorTools";
import { usePaintEyedropper } from "./paintEyedropper";
import { cssInk, gradientGeometry, inkVisible, solidInk, type PaintBounds, type PaintInk } from "./paintInk";
import { applyVectorSelectionStyle, readVectorSelectionStyle, type VectorStylePatch } from "./vectorInk";
import { hideVectorText, vectorTextAt, writeVectorText, type VectorTextAnchor } from "./vectorText";
import "./vectorPaint.css";

const initialStyle: VectorStyle = { fill: "#9966ff", stroke: "#000000", strokeWidth: 2, brushSize: 5, eraserSize: 20 };
const lastMode = new WeakMap<ScratchArtwork, VectorMode>();
const lastStyle = new WeakMap<ScratchArtwork, VectorStyle>();
const gestureModifiers = (event: { shiftKey: boolean; altKey: boolean }): VectorModifiers => ({ shift: event.shiftKey, alt: event.altKey });
type Drawing = { tool: VectorTool; style: VectorStyle; points: VectorPoint[]; modifiers: VectorModifiers };
type Drag = Drawing & { pointer: number; element: HTMLDivElement; origin: ArtworkSurface; width: number };
type Message = { text: string; offerCopy?: boolean };

export function VectorPaint({ surface, artwork, targetName, disabled }: { surface: ArtworkSurface; artwork: ScratchArtwork; targetName?: string; disabled?: boolean }) {
  const { appearance, source, sourceSize, view } = surface;
  const resolution = appearance.bitmapResolution;
  const placement = { pivot: surface.rotationCenter, resolution };
  const [tool, setTool] = useState<VectorMode>(() => lastMode.get(artwork) ?? (vectorSelectionIndices(artwork, targetName, surface)?.length ? "select" : "brush"));
  const text = usePaintText<VectorTextAnchor>(appearance, tool === "text");
  const [style, setStyle] = useState(() => lastStyle.get(artwork) ?? initialStyle);
  const [busy, setBusy] = useState(false);
  const [awaiting, setAwaiting] = useState<ArtworkSurface["source"]>();
  const [message, setMessage] = useState<Message>();
  const [preview, setPreview] = useState<Drawing>();
  const [staging, setStaging] = useState<{ member: string | null; xml: string }>();
  const drag = useRef<Drag>();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const eyedropper = usePaintEyedropper();
  const scopeRef = useRef<paper.PaperScope>();
  const helpId = useId();
  const maskId = useId();
  const textInkId = useId();
  const parsed = useMemo(() => {
    try {
      return { document: readVector(source.bytesBase64, sourceSize, surface.presentation?.images) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }, [source.bytesBase64, sourceSize, surface.presentation]);
  const document = parsed.document;
  const blocked = Boolean(disabled || surface.reading || busy || source === awaiting || !document || document.hasActiveContent);
  function report(error: unknown) {
    setMessage({ text: error instanceof Error ? error.message : String(error), offerCopy: error instanceof UnsafeVectorEdit });
  }

  function cancel() {
    const active = drag.current;
    if (!active) return;
    drag.current = undefined;
    if (active.element.hasPointerCapture(active.pointer)) active.element.releasePointerCapture(active.pointer);
    setPreview(undefined);
  }

  useLayoutEffect(() => {
    cancel();
    setMessage(undefined);
    setStaging(undefined);
    setAwaiting(undefined);
    eyedropper.cancel();
  }, [source, appearance.name, appearance.index]);
  useLayoutEffect(() => {
    if (blocked) { cancel(); eyedropper.cancel(); }
  }, [blocked]);
  useLayoutEffect(() => {
    lastMode.set(artwork, tool);
    lastStyle.set(artwork, style);
  }, [artwork, tool, style]);
  useLayoutEffect(() => {
    const cancelInBackground = () => cancel();
    window.addEventListener("blur", cancelInBackground);
    return () => {
      window.removeEventListener("blur", cancelInBackground);
      scopeRef.current?.project?.remove();
      scopeRef.current = undefined;
    };
  }, []);

  function coordinate(event: Pick<PointerEvent, "clientX" | "clientY">): VectorPoint | null {
    if (view) return view.toSource(event.clientX, event.clientY);
    const rect = (imageRef.current ?? surfaceRef.current)?.getBoundingClientRect();
    return rect?.width && rect.height ? { x: (event.clientX - rect.left) * sourceSize.width / rect.width, y: (event.clientY - rect.top) * sourceSize.height / rect.height } : null;
  }

  function sample(event: PointerEvent<HTMLDivElement>, point: VectorPoint) {
    const picked = eyedropper.pick(event, () => {
      const image = imageRef.current;
      if (!image?.complete || !image.naturalWidth) return undefined;
      const canvas = globalThis.document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d");
      if (!context) return undefined;
      if (point.x >= 0 && point.x < sourceSize.width && point.y >= 0 && point.y < sourceSize.height) {
        context.drawImage(image, -Math.floor(point.x), -Math.floor(point.y), sourceSize.width, sourceSize.height);
      }
      return context.getImageData(0, 0, 1, 1).data;
    });
    if (picked && event.target instanceof Element) event.target.closest<HTMLElement>("[role='region']")?.focus({ preventScroll: true });
    return picked;
  }

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (tool === "select" || tool === "reshape" || blocked || text.applying || drag.current || event.defaultPrevented || event.button !== 0 || !event.isPrimary) return;
    const point = coordinate(event);
    if (!point || sample(event, point)) return;
    event.preventDefault();
    const element = event.currentTarget;
    if (tool === "text") {
      if (!text.draft) openText(point);
      else void text.apply(acceptText).then((applied) => { if (applied) element.focus({ preventScroll: true }); });
      return;
    }
    element.focus({ preventScroll: true });
    element.setPointerCapture(event.pointerId);
    const width = tool === "brush" ? style.brushSize : tool === "eraser" ? style.eraserSize
      : inkVisible(style.strokeInk ?? style.stroke) ? style.strokeWidth : 0;
    const start = tool === "fill" ? point : snapVectorPoint(point, placement, width);
    const sourceStyle = resolution === 1 ? style : {
      ...style, strokeWidth: style.strokeWidth * resolution, brushSize: style.brushSize * resolution, eraserSize: style.eraserSize * resolution,
    };
    const next = { pointer: event.pointerId, element, origin: surface, tool, style: sourceStyle, width, points: [start], modifiers: gestureModifiers(event) };
    drag.current = next;
    setMessage(undefined);
    setPreview({ ...next });
  }

  const textFill = style.fillInk ?? style.fill;
  function openText(point: VectorPoint) {
    if (!document || text.draft) return;
    try {
      const anchor = vectorTextAt(document, scopeRef.current ??= geometryScope(), point, textFill, placement, surface.presentation);
      setStyle((current) => ({ ...current, fill: solidInk(anchor.fill), fillInk: anchor.fill }));
      text.open(anchor, anchor.text, anchor.style);
      setMessage(undefined);
    } catch (error) { report(error); }
  }

  function collect(active: Drag, event: PointerEvent<HTMLDivElement>) {
    active.modifiers = gestureModifiers(event);
    if (active.tool === "fill") return;
    if (active.tool !== "brush" && active.tool !== "eraser") {
      const point = coordinate(event);
      if (point) active.points[1] = snapVectorPoint(point, placement, active.width);
      return;
    }
    const coalesced = event.nativeEvent.getCoalescedEvents?.();
    for (const sample of coalesced?.length ? coalesced : [event]) {
      const raw = coordinate(sample);
      if (!raw) continue;
      const point = snapVectorPoint(raw, placement, active.width);
      const previous = active.points[active.points.length - 1];
      if (point.x !== previous.x || point.y !== previous.y) active.points.push(point);
    }
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId) return;
    collect(active, event);
    setPreview({ ...active });
  }

  async function finish(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId) return;
    if (!document || blocked || active.origin.source !== source) return cancel();
    collect(active, event);
    cancel();
    try {
      const revision = applyVectorGesture(document, scopeRef.current ??= geometryScope(), active,
        { pivot: active.origin.rotationCenter, resolution: active.origin.appearance.bitmapResolution },
        active.tool === "eraser" ? vectorSelectionIndices(artwork, targetName, active.origin) : undefined);
      if (revision) await commit(revision, active.origin);
    } catch (error) { report(error); }
  }

  async function commit(revision: VectorFile | (() => Promise<VectorFile | null>), origin: ArtworkSurface, onMember?: (member: string) => void): Promise<boolean> {
    if (blocked || origin.source !== source) return false;
    setBusy(true);
    setMessage(undefined);
    try {
      let noChange = false;
      const replaced = await artwork.replace(origin.appearance, async () => {
        const file = typeof revision === "function" ? await revision() : revision;
        if (!file) { noChange = true; return null; }
        if (!file.placement && !origin.presentation) setStaging({ member: origin.appearance.memberName, xml: file.xml });
        return {
          fileName: `${origin.appearance.name}.svg`,
          bytes: () => new TextEncoder().encode(file.xml),
          placement: file.placement,
        };
      }, onMember);
      if (noChange) return true;
      if (replaced) setAwaiting(origin.source);
      else {
        setStaging(undefined);
        setMessage({ text: "The appearance changed before the edit could be applied. Try again on the current version." });
      }
      return replaced;
    } catch (error) {
      setStaging(undefined);
      report(error);
      return false;
    } finally {
      setBusy(false);
    }
  }

  const acceptText: PaintTextAccept<VectorTextAnchor> = (draft, settings, layout) => {
    if (!document || blocked) return false;
    return commit(async () => writeVectorText(
      document, draft.at, draft.text, settings, await layout(), textFill, placement,
    ), surface);
  };

  async function duplicate() {
    if (!document || !targetName || busy || disabled || surface.reading) return;
    setBusy(true);
    try {
      const name = await artwork.append(targetName, {
        fileName: `${appearance.name} (editable copy).svg`,
        bytes: () => new TextEncoder().encode(simplifiedVector(document)),
        placement: { bitmapResolution: appearance.bitmapResolution, rotationCenterX: surface.rotationCenter.x, rotationCenterY: surface.rotationCenter.y },
      });
      if (name) setMessage({ text: `Created “${name}”. Select it in the rail to edit the copy.` });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  }

  function keys(event: KeyboardEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active) {
      if (event.type === "keydown" && tool === "text" && !blocked && !text.applying && event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        openText(surface.rotationCenter);
      } else selection.keys(event);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    } else if (event.key === "Shift" || event.key === "Alt") {
      active.modifiers = gestureModifiers(event);
      setPreview({ ...active });
    }
  }

  async function changeTool(next: VectorMode) {
    if (next !== tool && text.draft && !await text.apply(acceptText)) return;
    cancel();
    eyedropper.cancel();
    setTool(next);
    setMessage(undefined);
  }
  const selecting = tool === "select";
  const selection = useVectorSelection({ surface, artwork, targetName, document, enabled: selecting, blocked,
    scope: () => scopeRef.current ??= geometryScope(), commit, report, enable: () => changeTool("select") });
  const styleObjects = selecting && selection.objects.filter(({ element }) => element.localName !== "image");
  const selectionStyle = document && styleObjects ? readVectorSelectionStyle(document, styleObjects, resolution) : undefined;

  function changeSelectionStyle(patch: VectorStylePatch) {
    if (!document || !styleObjects || blocked) return;
    try {
      const revision = applyVectorSelectionStyle(document, styleObjects, patch, placement);
      if (revision) selection.commitStyle(revision);
    } catch (error) { report(error); }
  }
  const explanation = message ?? (document?.hasActiveContent ? { text: "This SVG contains features that cannot be edited safely here.", offerCopy: true }
    : parsed.error ? { text: parsed.error } : selection.error instanceof Error ? { text: selection.error.message, offerCopy: selection.error instanceof UnsafeVectorEdit } : undefined);
  const controls = <>
    <VectorTools tool={tool} style={style} onTool={changeTool}
      onStyle={(next) => { eyedropper.cancel(); setStyle((current) => ({ ...current, ...next })); }}
      onSample={eyedropper.arm} disabled={blocked || text.applying} selectionStyle={selectionStyle} onSelectionStyle={changeSelectionStyle} />
    {eyedropper.active && <div className="sb-ink__sampling" role="status">Pick a colour on the artwork · Esc to cancel</div>}
    {selecting ? selection.controls : null}
    {tool === "text" && <PaintTextControls text={text} disabled={blocked || text.applying}
      focusCanvas={() => surfaceRef.current?.focus({ preventScroll: true })} accept={acceptText} />}
    <div className="sb-vector-tools__notice">
      {explanation && <span role="status">{explanation.text}{explanation.offerCopy && document && targetName
        ? " An editable copy keeps supported shapes only and leaves the original unchanged." : ""}</span>}
      <ArtworkConversion key={`${appearance.index}:${appearance.memberName}`} surface={surface} artwork={artwork}
        disabled={Boolean(disabled || busy || surface.reading || source === awaiting || text.draft)} />
      {explanation?.offerCopy && document && targetName
        ? <button type="button" className="sb-art__button" disabled={disabled || busy || surface.reading} onClick={() => void duplicate()}>Create editable copy</button> : null}
    </div>
  </>;

  const bounds = view?.workBounds ?? { x: 0, y: 0, ...sourceSize };
  const textTarget = text.draft?.at;
  const textUnderlay = useMemo(() => document && textTarget && textTarget.index >= 0
    ? hideVectorText(document, textTarget, surface.presentation) : undefined, [document, textTarget, surface.presentation]);
  const image = staging && staging.member === appearance.memberName ? `data:image/svg+xml,${encodeURIComponent(staging.xml)}`
    : (!eyedropper.active && textUnderlay) || surface.imageUrl;
  const erasePreview = preview?.tool === "eraser" && !blocked;
  return <>
    {view?.toolbarHost ? createPortal(controls, view.toolbarHost) : !view ? controls : null}
    {tool === "reshape" && document ? <VectorPathReshape document={document} scope={scopeRef.current ??= geometryScope()} surface={surface} bounds={bounds}
      image={image} disabled={blocked} commit={commit} report={report} /> : <>
    <span id={helpId} hidden>Drawing snaps to native pixels. Hold Shift for constrained lines and shapes, Alt to draw shapes from their centre, and Escape to cancel.</span>
    {!erasePreview ? <img ref={imageRef} src={selection.image?.url ?? image} style={selection.image?.style} alt={appearance.name} draggable={false} className="sb-vector-image" /> : null}
    {selecting ? <div className="sb-vector-selection-ink" data-paint-area="" data-sampling={eyedropper.active || undefined}
      onPointerDownCapture={(event) => {
        if (blocked || !eyedropper.active || event.button !== 0 || !event.isPrimary) return;
        const point = coordinate(event);
        if (point) sample(event, point);
      }}>{selection.overlay}</div> : <div
      className={`sb-vector-surface${blocked ? " sb-vector-surface--blocked" : ""}`}
      style={{ left: `${bounds.x * 100 / sourceSize.width}%`, top: `${bounds.y * 100 / sourceSize.height}%`, width: `${bounds.width * 100 / sourceSize.width}%`, height: `${bounds.height * 100 / sourceSize.height}%` }}
      ref={surfaceRef}
      tabIndex={0}
      role="region"
      aria-label="Vector drawing surface"
      aria-describedby={helpId}
      aria-disabled={blocked}
      data-sampling={eyedropper.active || undefined}
      data-paint-area=""
      onPointerDown={begin}
      onPointerMove={move}
      onPointerUp={(event) => void finish(event)}
      onPointerCancel={(event) => { if (drag.current?.pointer === event.pointerId) cancel(); }}
      onLostPointerCapture={(event) => { if (drag.current?.pointer === event.pointerId) cancel(); }}
      onKeyDown={keys}
      onKeyUp={keys}
      onBlur={cancel}
    >
      {textTarget && !eyedropper.active && <svg className="sb-paint-text__preview" aria-hidden="true" viewBox={`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`} preserveAspectRatio="none">
        <g transform={(textTarget.imported && text.outline ? textTarget.toSource.translate(
          -textTarget.imported.align * text.outline.advance, -text.style.size,
        ) : textTarget.toSource).toString()}>
          {text.outline && <>
            <defs><PreviewGradient id={textInkId} ink={textFill}
              bounds={typeof textTarget.fill !== "string" && typeof textFill !== "string" && textTarget.fill.kind === textFill.kind
                ? textTarget.fillBounds ?? text.outline.bounds : text.outline.bounds} /></defs>
            <path d={text.outline.path} fill={typeof textFill === "string" ? cssInk(textFill) : `url(#${textInkId})`} />
          </>}
          <rect {...(text.outline?.bounds ?? { x: 0, y: 0, width: 1, height: text.style.size })} />
        </g>
      </svg>}
      {preview && !blocked ? <svg aria-hidden="true" viewBox={`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`} preserveAspectRatio="none">
        {erasePreview ? <>
          <defs><mask id={maskId} maskUnits="userSpaceOnUse" x={bounds.x} y={bounds.y} width={bounds.width} height={bounds.height}>
            <rect {...bounds} fill="white" />
            <StrokePreview points={preview.points} width={preview.style.eraserSize} colour="black" />
          </mask></defs>
          <image href={image} width={sourceSize.width} height={sourceSize.height} preserveAspectRatio="none" mask={`url(#${maskId})`} />
        </> : <MarkPreview {...preview} resolution={resolution} />}
      </svg> : null}
    </div>}
    </>}
  </>;
}

function StrokePreview({ points, width, colour }: { points: readonly VectorPoint[]; width: number; colour: string }) {
  return points.length === 1 ? <circle cx={points[0].x} cy={points[0].y} r={width / 2} fill={colour} />
    : <polyline points={points.map(({ x, y }) => `${x},${y}`).join(" ")} fill="none" stroke={colour} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />;
}

function PreviewGradient({ id, ink, bounds }: { id: string; ink: PaintInk; bounds: PaintBounds }) {
  if (typeof ink === "string") return null;
  const stops = ink.stops.map(({ colour, offset }, i) => <stop key={i} offset={offset} stopColor={cssInk(colour)} />);
  const geometry = gradientGeometry(ink.kind, bounds);
  return "r" in geometry ? <radialGradient id={id} gradientUnits="userSpaceOnUse" {...geometry}>{stops}</radialGradient>
    : <linearGradient id={id} gradientUnits="userSpaceOnUse" {...geometry}>{stops}</linearGradient>;
}

function MarkPreview({ tool, style, points, modifiers, resolution }: Drawing & { resolution: number }) {
  const id = useId();
  const fillInk = style.fillInk ?? style.fill, strokeInk = style.strokeInk ?? style.stroke;
  const fillId = `${id}-fill`, strokeId = `${id}-stroke`;
  const fill = typeof fillInk === "string" ? fillInk : `url(#${fillId})`;
  const stroke = { stroke: typeof strokeInk === "string" ? strokeInk : `url(#${strokeId})`, strokeWidth: style.strokeWidth, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (tool === "brush") return <StrokePreview points={points} width={style.brushSize} colour={style.fill} />;
  const start = points[0], end = points[1];
  if (!end || tool === "fill" || tool === "eraser") return null;
  if (tool === "line") {
    const [a, b] = lineEnds(start, end, modifiers, resolution);
    const bounds = markBounds(a, b, { shift: false, alt: false });
    return <><defs><PreviewGradient id={strokeId} ink={strokeInk} bounds={bounds} /></defs><line x1={a.x} y1={a.y} x2={b.x} y2={b.y} {...stroke} /></>;
  }
  const bounds = markBounds(start, end, modifiers, resolution);
  return <>
    <defs><PreviewGradient id={fillId} ink={fillInk} bounds={bounds} /><PreviewGradient id={strokeId} ink={strokeInk} bounds={bounds} /></defs>
    {tool === "rectangle" ? <rect {...bounds} {...stroke} fill={fill} />
      : <ellipse cx={bounds.x + bounds.width / 2} cy={bounds.y + bounds.height / 2} rx={bounds.width / 2} ry={bounds.height / 2} {...stroke} fill={fill} />}
  </>;
}
