import { useEffect, useRef, useState, type MouseEvent, type Ref } from "react";
import { Camera, Flag, List, LoaderCircle, RotateCw, Square, Video, Volume2, VolumeX, X, ZoomIn } from "lucide-react";
import type { DeployFrameEvent, ProjectType, WidgetConfigSnapshot, WidgetFieldValues } from "@dartsnut/desktop-contracts";
import {
  EMULATOR_MAIN_PANEL_RECT,
  createHiddenVenvPrepDisplay,
  emulatorPanelPlacements,
  nextVenvPrepDisplay,
  nextFrameRenderGeneration,
  shouldRenderFrameGeneration,
  VENV_PREP_STATUS_HOLD_MS,
  VENV_PREP_STATUS_PREFIX,
  type EmulatorFrame,
  type EmulatorLogEntry,
  type EmulatorRect,
  type EmulatorStateSnapshot,
  type VenvPrepDisplay,
} from "@dartsnut/emulator-protocol";
import { cn } from "./cn";
import { DART_LEGEND_INDEXES, resolveDartShortcut } from "./emulatorDarts";
import { toDartCoord } from "./emulatorDartCoord";
import {
  CAPTURE_ZOOMS,
  captureOutputSizes,
  formatRecordingElapsed,
  type CaptureMode,
  type CaptureZoom,
} from "./emulatorCapture";
import {
  canStartOrReloadEmulator,
  emulatorFrameFeed,
  isRunningProcessWorkspaceMismatch,
  isWidgetConfigForWorkspace,
  resolveEmulatorProjectType,
  shouldShowWidgetParams,
  shouldShowWorkspaceFaultLabel,
} from "./emulatorProjectUi";
import { canControlScratchRun } from "./scratchRunControls";
import { DEFAULT_SCRATCH_RUN_TARGET, SCRATCH_RUN_TARGETS, type ScratchRunTarget } from "./scratch/runTarget";
import { WorkspaceFaultLabel } from "./WorkspaceFaultLabel";
import type { WorkspaceFaultReason } from "./workspaceFaultCopy";
import { applyWidgetParamsAndReload, type WidgetValueStore } from "./widgetParams";
import { WidgetParamsEditor } from "./WidgetParamsEditor";
import { tauriClient } from "./lib/tauriClient";

type DartCoord = { x: number; y: number } | null;
type UiEmulatorLogEntry = EmulatorLogEntry & { id: string };
type PendingFrameJob = EmulatorFrame & { generation: number };
type WorkerFrameResult = {
  bitmap?: ImageBitmap;
  width?: number;
  height?: number;
  generation?: number;
  sequence?: number;
  kind?: string;
};

const defaultState: EmulatorStateSnapshot = {
  widgetPath: null,
  running: false,
  fps: 0,
  status: "Idle",
  audioMuted: false,
  gifRecording: false,
  gifSaving: false,
  gifElapsedMs: 0,
};

const DART_COLORS = Array.from({ length: 12 }, (_, idx) => {
  const cycle = idx % 4;
  if (cycle === 0) return "#003cff";
  if (cycle === 1) return "#ff0000";
  if (cycle === 2) return "#00ff00";
  return "#ffd800";
});

const emuToolbarBtn = "ui-toolbar-btn";

const emuToolbarIconBtn = cn(emuToolbarBtn, "ui-toolbar-icon-btn");

/**
 * Physical keys that press the panel's buttons. Space stands in for A because a
 * Scratch project authored to start on `space` has no other way to start on a
 * device with six buttons — the engine applies the same alias.
 */
const EMULATOR_BUTTON_KEYS: Record<string, "A" | "B" | "UP" | "DOWN" | "LEFT" | "RIGHT"> = {
  k: "A",
  " ": "A",
  l: "B",
  w: "UP",
  s: "DOWN",
  a: "LEFT",
  d: "RIGHT",
  arrowup: "UP",
  arrowdown: "DOWN",
  arrowleft: "LEFT",
  arrowright: "RIGHT",
};

const BRIDGE_DEBUG_PREFIX = "[bridge]";

function isBridgeDebugStdout(entry: UiEmulatorLogEntry): boolean {
  return entry.source === "stdout" && entry.text.trimStart().startsWith(BRIDGE_DEBUG_PREFIX);
}

function isEmulatorStoppedWithError(state: EmulatorStateSnapshot): boolean {
  if (state.running) {
    return false;
  }
  if (state.lastError?.trim()) {
    return true;
  }
  const s = state.status;
  return s === "Bridge error" || s === "Command failed";
}

export type EmulatorPanelProps = {
  workspacePath: string;
  workspaceProjectType: ProjectType | null;
  /** Backend reason code when the workspace cannot run; null when healthy. */
  workspaceFaultReason: WorkspaceFaultReason | null;
  /** Every problem the backend found for this workspace, when it reported more than one. */
  workspaceFaultProblems?: WorkspaceFaultReason[];
  /** Re-classifies the workspace; resolves to the fresh reason, or null when healthy. */
  onRetryWorkspace: () => Promise<string | null>;
  /** Sends a repair prompt into the current chat session, when the app can. */
  onAskAgentToFix?: (problems: WorkspaceFaultReason[]) => void | Promise<void>;
  widgetConfig: WidgetConfigSnapshot;
  widgetValuesByConfig: WidgetValueStore;
  onWidgetValuesChange: (configKey: string, values: WidgetFieldValues) => void;
  onEmulatorConfigChange: (snapshot: WidgetConfigSnapshot) => void;
  /** The block editor is mid-drag: the flag would start a run of a script still being written. */
  scratchDragging?: boolean;
  scratchRunTarget?: ScratchRunTarget;
  withScratchSave?: <T>(action: () => Promise<T>) => Promise<T | null>;
  scratchSpriteHostRef?: Ref<HTMLDivElement>;
};

export function EmulatorPanel({
  workspacePath,
  workspaceProjectType,
  workspaceFaultReason,
  workspaceFaultProblems,
  onRetryWorkspace,
  onAskAgentToFix,
  widgetConfig,
  widgetValuesByConfig,
  onWidgetValuesChange,
  onEmulatorConfigChange,
  scratchDragging = false,
  scratchRunTarget,
  withScratchSave = (action) => action(),
  scratchSpriteHostRef,
}: EmulatorPanelProps) {
  const CANVAS_BASE_WIDTH = 588;
  const CANVAS_BASE_HEIGHT = 800;
  const [state, setState] = useState<EmulatorStateSnapshot>(defaultState);
  const [selectedDartIndex, setSelectedDartIndex] = useState(0);
  const [dartCoords, setDartCoords] = useState<DartCoord[]>(Array.from({ length: 12 }, () => null));
  const [captureFps, setCaptureFps] = useState(0);
  const [renderFps, setRenderFps] = useState(0);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [captureDialog, setCaptureDialog] = useState<CaptureMode | null>(null);
  const [captureZoom, setCaptureZoom] = useState<CaptureZoom>(4);
  const [frameSize, setFrameSize] = useState<{ width: number; height: number } | null>(null);
  const [logsOpen, setLogsOpen] = useState(false);
  const [logsPaused, setLogsPaused] = useState(false);
  const [emulatorLogs, setEmulatorLogs] = useState<UiEmulatorLogEntry[]>([]);
  const [captureToast, setCaptureToast] = useState<string | null>(null);
  const [captureFolder, setCaptureFolder] = useState<string | null>(null);
  const [venvPrepDisplay, setVenvPrepDisplay] = useState<VenvPrepDisplay>(() => createHiddenVenvPrepDisplay());
  const [frameRenderError, setFrameRenderError] = useState(false);
  const [deviceActive, setDeviceActive] = useState(false);
  const [deviceTarget, setDeviceTarget] = useState<ScratchRunTarget>();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const zoomCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const logsBodyRef = useRef<HTMLDivElement | null>(null);
  const frameWorkerRef = useRef<Worker | null>(null);
  const workerBusyRef = useRef(false);
  const pendingFrameRef = useRef<PendingFrameJob | null>(null);
  const frameRenderGenerationRef = useRef(0);
  const nextWorkerSequenceRef = useRef(0);
  const activeWorkerSequenceRef = useRef<number | null>(null);
  // Set once a frame has actually been presented; survives the workspace going
  // faulty so the frozen frame can be labelled stale instead of silently kept.
  const framePresentedRef = useRef(false);
  const gridOverlayCacheRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const captureTimesRef = useRef<number[]>([]);
  const renderTimesRef = useRef<number[]>([]);
  const lastMetricsUpdateMsRef = useRef(0);
  const backgroundRef = useRef<HTMLImageElement | null>(null);
  const currentDartIndexRef = useRef<number>(0);
  const lastRightClickMsRef = useRef<number>(0);
  const captureToastTimerRef = useRef<number | null>(null);
  const lastCaptureToastStatusRef = useRef<string | null>(null);
  const venvPrepDisplayRef = useRef<VenvPrepDisplay>(createHiddenVenvPrepDisplay());
  const venvPrepHideTimerRef = useRef<number | null>(null);
  const stateRef = useRef<EmulatorStateSnapshot>(defaultState);
  const frameFeedRef = useRef<"local" | "device">("local");
  const latestFrames = useRef<Partial<Record<"local" | "device", EmulatorFrame>>>({});
  const restartFrameWorkerRef = useRef<(() => void) | null>(null);
  const normalizedWidgetType = state.widgetType?.toLowerCase() ?? null;
  const activeProjectType = resolveEmulatorProjectType(
    normalizedWidgetType,
    state.running,
    state.widgetPath,
    workspaceProjectType,
    workspacePath,
  );
  const configMatchesWorkspace = isWidgetConfigForWorkspace(widgetConfig.confPath, workspacePath);
  const configMatchesRunningProcess =
    state.running && isWidgetConfigForWorkspace(widgetConfig.confPath, state.widgetPath);
  const configIsRelevant = state.running ? configMatchesRunningProcess : configMatchesWorkspace;
  const showParamsPanel =
    widgetConfig.status === "ready" &&
    configIsRelevant &&
    shouldShowWidgetParams(activeProjectType, widgetConfig.status);
  const runningProcessWorkspaceMismatch = isRunningProcessWorkspaceMismatch(
    state.running,
    state.widgetPath,
    workspacePath,
  );
  // Before the preview starts (or while it restarts), use the workspace's selection.
  // An emulator still running another workspace instead follows that process.
  const selectedTarget = runningProcessWorkspaceMismatch ? undefined : scratchRunTarget;
  const scratchWidgetPreview = activeProjectType === "scratch"
    && SCRATCH_RUN_TARGETS[selectedTarget ?? state.scratchRunTarget ?? DEFAULT_SCRATCH_RUN_TARGET]?.role === "widget";
  const frameFeed = emulatorFrameFeed(deviceActive, scratchRunTarget, deviceTarget);
  const showDartLegend = activeProjectType === "game" || (activeProjectType === "scratch" && !scratchWidgetPreview);
  const projectKindLabel =
    activeProjectType === "widget"
      ? "Widget"
      : activeProjectType === "game"
        ? "Game"
        : activeProjectType === "scratch"
          ? "Scratch"
          : "Unknown";
  const stoppedWithError = isEmulatorStoppedWithError(state);
  const venvPreparing = venvPrepDisplay.visible;
  const venvPrepMessage = venvPrepDisplay.message;
  const audioToggleLabel = state.audioMuted ? "Unmute emulator audio" : "Mute emulator audio";
  const gifElapsed = formatRecordingElapsed(state.gifElapsedMs ?? 0);
  const gifRecording = state.gifRecording === true;
  const gifSaving = state.gifSaving === true;
  const gifProgress = Math.min(1, Math.max(0, (state.gifElapsedMs ?? 0) / 30_000));
  const workspaceFaulted = Boolean(workspaceFaultReason);
  // The running-foreign-workspace alert outranks the workspace fault label:
  // the panel is still showing a valid workspace, just not the selected one.
  const showWorkspaceFault = shouldShowWorkspaceFaultLabel(workspaceFaultReason, runningProcessWorkspaceMismatch);
  // A stale frame from before the fault stays on the canvas, marked, instead of
  // going black — blanking the surface would repeat the ambiguity this removes.
  // A running session that goes faulty keeps rendering its own (valid) workspace,
  // so only the frozen case is labelled stale.
  const showStaleFrameMarker = workspaceFaulted && !state.running && framePresentedRef.current;
  // Start only: Reload has its own gate below, because reloading to the
  // selected workspace is the fix for a foreign-workspace panel.
  const canStartEmulator = canStartOrReloadEmulator(workspacePath, { workspaceFaulted });
  const canControlRun = canControlScratchRun(activeProjectType, state.running, Boolean(frameSize));
  const canGreenFlag = canControlRun && !scratchDragging;
  // Reloading back to the *selected* workspace is the fix for a panel pinned to
  // a foreign one, so that control must not inherit the fault gate.
  const canReloadCurrentWorkspace = canStartOrReloadEmulator(workspacePath);
  const [retryingWorkspace, setRetryingWorkspace] = useState(false);
  const [retryingScratchSetup, setRetryingScratchSetup] = useState(false);
  const [askingAgentToFix, setAskingAgentToFix] = useState(false);

  useEffect(() => {
    const body = logsBodyRef.current;
    if (!logsOpen || logsPaused || !body) {
      return;
    }
    body.scrollTop = body.scrollHeight;
  }, [emulatorLogs, logsOpen, logsPaused]);

  useEffect(() => {
    return () => {
      if (captureToastTimerRef.current !== null) {
        window.clearTimeout(captureToastTimerRef.current);
      }
      if (venvPrepHideTimerRef.current !== null) {
        window.clearTimeout(venvPrepHideTimerRef.current);
      }
    };
  }, []);

  function drawZoomedFrame(): boolean {
    const canvas = zoomCanvasRef.current;
    if (!canvas) return true;
    const source = canvasRef.current;
    try {
      const ctx = canvas.getContext("2d");
      if (!ctx || !source) return false;
      ctx.imageSmoothingEnabled = false;
      // The preview already contains the grid and the device artwork.
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
      return true;
    } catch {
      return false;
    }
  }

  /** Paint black under PixelDarts.png so transparent screen holes keep the asset's rounded corners. */
  function paintCanvasBlackBase(ctx: CanvasRenderingContext2D, width: number, height: number) {
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, width, height);
  }

  function drawBackgroundOnly() {
    const canvas = canvasRef.current;
    try {
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return;
      ctx.imageSmoothingEnabled = false;
      paintCanvasBlackBase(ctx, canvas.width, canvas.height);
      if (backgroundRef.current) {
        ctx.drawImage(backgroundRef.current, 0, 0, canvas.width, canvas.height);
      }
      if (!drawZoomedFrame()) setFrameRenderError(true);
    } catch {
      setFrameRenderError(true);
    }
  }

  /** Clear last frame and pending work so the preview does not show a stale capture after stop. */
  function wipePreviewCanvas() {
    frameRenderGenerationRef.current = nextFrameRenderGeneration(frameRenderGenerationRef.current);
    activeWorkerSequenceRef.current = null;
    pendingFrameRef.current = null;
    framePresentedRef.current = false;
    setFrameSize(null);
    setFrameRenderError(false);
    workerBusyRef.current = false;
    setDartCoords(Array.from({ length: 12 }, () => null));
    drawBackgroundOnly();
  }

  function getGridOverlay(frameWidth: number, frameHeight: number) {
    const key = `${frameWidth}x${frameHeight}`;
    const cached = gridOverlayCacheRef.current.get(key);
    if (cached) return cached;

    const overlay = document.createElement("canvas");
    overlay.width = CANVAS_BASE_WIDTH;
    overlay.height = CANVAS_BASE_HEIGHT;
    const g = overlay.getContext("2d");
    if (!g) return null;
    g.fillStyle = "rgba(0, 0, 0, 0.20)";

    const drawGrid = (rect: EmulatorRect, columns: number, rows: number) => {
      const { x, y, width, height } = rect;
      for (let col = 0; col < columns; col += 1) {
        g.fillRect(x + Math.round((col * width) / columns), y, 1, height);
      }
      for (let row = 0; row < rows; row += 1) {
        g.fillRect(x, y + Math.round((row * height) / rows), width, 1);
      }
    };

    const panels = emulatorPanelPlacements(frameWidth, frameHeight);
    for (const { sourceRect, hardwareRect } of panels) {
      drawGrid(hardwareRect, sourceRect.width, sourceRect.height);
    }
    if (panels.length === 0) drawGrid(EMULATOR_MAIN_PANEL_RECT, 128, 128);
    gridOverlayCacheRef.current.set(key, overlay);
    return overlay;
  }

  function drawFrameToCanvas(bitmap: ImageBitmap, width: number, height: number): boolean {
    const canvas = canvasRef.current;
    if (!canvas) return false;
    try {
      const ctx = canvas.getContext("2d");
      if (!ctx) return false;
      ctx.imageSmoothingEnabled = false;
      paintCanvasBlackBase(ctx, canvas.width, canvas.height);
      const panels = emulatorPanelPlacements(width, height);
      for (const { sourceRect: src, hardwareRect: dst } of panels) {
        // Put exact half-pixel ties on the same side as the rounded grid edges.
        const inset = dst.width % src.width || dst.height % src.height ? 1 / 64 : 0;
        ctx.drawImage(
          bitmap, src.x, src.y, src.width, src.height,
          dst.x + inset, dst.y + inset, dst.width, dst.height,
        );
      }
      if (panels.length === 0) {
        const { x, y, width: w, height: h } = EMULATOR_MAIN_PANEL_RECT;
        ctx.drawImage(bitmap, x, y, w, h);
      }
      const overlay = getGridOverlay(width, height);
      if (overlay) {
        ctx.drawImage(overlay, 0, 0);
      }
      if (backgroundRef.current) {
        ctx.drawImage(backgroundRef.current, 0, 0, canvas.width, canvas.height);
      }
      return drawZoomedFrame();
    } catch {
      return false;
    }
  }

  function updateNormalizedFps(nowMs: number) {
    const floor = nowMs - 1000;
    captureTimesRef.current = captureTimesRef.current.filter((ts) => ts >= floor);
    renderTimesRef.current = renderTimesRef.current.filter((ts) => ts >= floor);
    if (nowMs - lastMetricsUpdateMsRef.current >= 250) {
      setCaptureFps(captureTimesRef.current.length);
      setRenderFps(renderTimesRef.current.length);
      lastMetricsUpdateMsRef.current = nowMs;
    }
  }

  function postFrameJob(job: PendingFrameJob) {
    const worker = frameWorkerRef.current;
    if (!worker) return;
    const sequence = nextWorkerSequenceRef.current + 1;
    nextWorkerSequenceRef.current = sequence;
    activeWorkerSequenceRef.current = sequence;
    workerBusyRef.current = true;
    worker.postMessage({ ...job, sequence });
  }

  function enqueueFrame(frame: EmulatorFrame) {
    const now = performance.now();
    captureTimesRef.current.push(now);
    updateNormalizedFps(now);
    if (!frameWorkerRef.current) return;
    const job = { ...frame, generation: frameRenderGenerationRef.current };
    if (workerBusyRef.current) pendingFrameRef.current = job;
    else postFrameJob(job);
  }

  useEffect(() => {
    if (frameFeedRef.current === frameFeed) return;
    frameFeedRef.current = frameFeed;
    wipePreviewCanvas();
    const latest = latestFrames.current[frameFeed];
    if (latest) enqueueFrame(latest);
  }, [frameFeed]);

  useEffect(() => { setDeviceTarget(undefined); }, [scratchRunTarget]);

  function postPendingFrameJob() {
    const pending = pendingFrameRef.current;
    if (!pending || !frameWorkerRef.current) return;
    pendingFrameRef.current = null;
    postFrameJob(pending);
  }
  function retryFrameRenderer() {
    frameRenderGenerationRef.current = nextFrameRenderGeneration(frameRenderGenerationRef.current);
    activeWorkerSequenceRef.current = null;
    pendingFrameRef.current = null;
    workerBusyRef.current = false;
    gridOverlayCacheRef.current.clear();
    setFrameSize(null);
    setFrameRenderError(false);
    restartFrameWorkerRef.current?.();
    drawBackgroundOnly();
  }

  useEffect(() => {
    let disposed = false;

    function closeBitmap(bitmap?: ImageBitmap): void {
      try {
        bitmap?.close();
      } catch {
        // A WebKit bitmap may already be detached after the view resumes.
      }
    }

    function createFrameWorker(): void {
      try {
        const worker = new Worker(new URL("./frameWorker.ts", import.meta.url), { type: "module" });
        worker.onmessage = handleWorkerMessage;
        frameWorkerRef.current = worker;
      } catch {
        frameWorkerRef.current = null;
        setFrameRenderError(true);
      }
    }

    function restartFrameWorker(): void {
      frameWorkerRef.current?.terminate();
      frameWorkerRef.current = null;
      activeWorkerSequenceRef.current = null;
      workerBusyRef.current = false;
      if (!disposed) {
        createFrameWorker();
      }
    }

    function handleFrameRenderFailure(): void {
      if (disposed) return;
      setFrameRenderError(true);
      gridOverlayCacheRef.current.clear();
      drawBackgroundOnly();
      restartFrameWorker();
      postPendingFrameJob();
    }

    function handleWorkerMessage(event: MessageEvent): void {
      const data = event.data as WorkerFrameResult;
      if (disposed) {
        closeBitmap(data?.bitmap);
        return;
      }
      if (!data || typeof data.sequence !== "number" || data.sequence !== activeWorkerSequenceRef.current) {
        closeBitmap(data?.bitmap);
        return;
      }
      activeWorkerSequenceRef.current = null;
      if (data.kind === "workerNack") {
        workerBusyRef.current = false;
        postPendingFrameJob();
        return;
      }
      if (
        !data.bitmap ||
        typeof data.width !== "number" ||
        typeof data.height !== "number" ||
        typeof data.generation !== "number"
      ) {
        closeBitmap(data.bitmap);
        workerBusyRef.current = false;
        handleFrameRenderFailure();
        return;
      }
      const payload = data as Required<Pick<WorkerFrameResult, "bitmap" | "width" | "height" | "generation">>;
      if (!shouldRenderFrameGeneration(payload.generation, frameRenderGenerationRef.current)) {
        closeBitmap(payload.bitmap);
        workerBusyRef.current = false;
        postPendingFrameJob();
        return;
      }
      setFrameSize((current) =>
        current?.width === payload.width && current.height === payload.height
          ? current
          : { width: payload.width, height: payload.height }
      );
      const rendered = drawFrameToCanvas(payload.bitmap, payload.width, payload.height);
      closeBitmap(payload.bitmap);
      if (!rendered) {
        workerBusyRef.current = false;
        handleFrameRenderFailure();
        return;
      }
      setFrameRenderError(false);
      framePresentedRef.current = true;
      const now = performance.now();
      renderTimesRef.current.push(now);
      updateNormalizedFps(now);
      workerBusyRef.current = false;
      postPendingFrameJob();
    }

    restartFrameWorkerRef.current = restartFrameWorker;
    createFrameWorker();

    void (async () => {
      try {
        const bg = await tauriClient.getEmulatorBackground();
        if (bg?.url) {
          const img = new Image();
          img.src = bg.url;
          img.onerror = () => {};
          img.onload = () => {
            backgroundRef.current = img;
            drawBackgroundOnly();
          };
        } else {
          drawBackgroundOnly();
        }
      } catch {
        setFrameRenderError(true);
      }
    })();

    const stopState = tauriClient.onEmulatorState((nextState) => {
      stateRef.current = nextState;
      setState(nextState);
      const nowMs = Date.now();
      const nextPrepDisplay = nextVenvPrepDisplay(venvPrepDisplayRef.current, nextState.status, nowMs);
      venvPrepDisplayRef.current = nextPrepDisplay;
      setVenvPrepDisplay(nextPrepDisplay);
      if (venvPrepHideTimerRef.current !== null) {
        window.clearTimeout(venvPrepHideTimerRef.current);
        venvPrepHideTimerRef.current = null;
      }
      if (nextPrepDisplay.visible && !nextState.status.startsWith(VENV_PREP_STATUS_PREFIX)) {
        const hideDelayMs = Math.max(0, (nextPrepDisplay.observedAtMs ?? nowMs) + VENV_PREP_STATUS_HOLD_MS - nowMs);
        venvPrepHideTimerRef.current = window.setTimeout(() => {
          const hidden = createHiddenVenvPrepDisplay();
          venvPrepDisplayRef.current = hidden;
          setVenvPrepDisplay(hidden);
          venvPrepHideTimerRef.current = null;
        }, hideDelayMs);
      }
      if (!nextState.running && nextState.widgetPath == null) {
        delete latestFrames.current.local;
        if (frameFeedRef.current === "local") wipePreviewCanvas();
      }
      const isCaptureComplete =
        typeof nextState.status === "string" &&
        (nextState.status.startsWith("Screenshot captured: ") || nextState.status.startsWith("GIF recorded: "));
      if (isCaptureComplete && lastCaptureToastStatusRef.current !== nextState.status) {
        lastCaptureToastStatusRef.current = nextState.status;
        setCaptureToast(nextState.status);
        setCaptureFolder(nextState.lastCapturePath || null);
        if (captureToastTimerRef.current !== null) {
          window.clearTimeout(captureToastTimerRef.current);
        }
        captureToastTimerRef.current = window.setTimeout(() => {
          setCaptureToast(null);
          setCaptureFolder(null);
          captureToastTimerRef.current = null;
        }, 3500);
      }
    });

    const stopFrame = tauriClient.onEmulatorFrame((frame: EmulatorFrame) => {
      if (stateRef.current.widgetPath == null) return;
      latestFrames.current.local = frame;
      if (frameFeedRef.current === "local") enqueueFrame(frame);
    });

    const stopDeployFrame = tauriClient.onDeployFrame?.((event: DeployFrameEvent) => {
      setDeviceActive(event.active);
      if (!event.active) {
        delete latestFrames.current.device;
        setDeviceTarget(undefined);
        return;
      }
      latestFrames.current.device = event.frame;
      if (frameFeedRef.current === "device") enqueueFrame(event.frame);
    });

    const stopLog = tauriClient.onEmulatorLog((entry: EmulatorLogEntry) => {
      if (typeof entry?.text !== "string") {
        return;
      }
      if (entry.text.startsWith("[python-setup]")) {
        return;
      }
      if (logsPaused) return;
      const logEntry: UiEmulatorLogEntry = {
        ...entry,
        id: `${entry.timestampMs}-${Math.random().toString(16).slice(2, 8)}`,
      };
      setEmulatorLogs((prev) => {
        const next = [...prev, logEntry];
        return next.length > 800 ? next.slice(next.length - 800) : next;
      });
    });

    return () => {
      disposed = true;
      restartFrameWorkerRef.current = null;
      stopState();
      stopFrame();
      stopDeployFrame?.();
      stopLog();
      frameWorkerRef.current?.terminate();
      frameWorkerRef.current = null;
    };
  }, [logsPaused]);

  useEffect(() => {
    const stopSessionReset = tauriClient.onSessionReset(() => {
      setEmulatorLogs([]);
      wipePreviewCanvas();
    });
    const stopLogsClear = tauriClient.onEmulatorLogsClear?.(() => {
      setEmulatorLogs([]);
    });
    return () => {
      stopSessionReset();
      stopLogsClear?.();
    };
  }, []);

  useEffect(() => {
    if (zoomOpen && !drawZoomedFrame()) setFrameRenderError(true);
  }, [zoomOpen]);

  useEffect(() => {
    if (scratchWidgetPreview) setDartCoords(Array.from({ length: 12 }, () => null));
  }, [scratchWidgetPreview]);

  useEffect(() => {
    if (scratchWidgetPreview) return;
    type PanelButton = (typeof EMULATOR_BUTTON_KEYS)[string];
    const heldKeys = new Map<string, PanelButton>();
    const isHeld = (button: PanelButton) => {
      for (const active of heldKeys.values()) if (active === button) return true;
      return false;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (event.target instanceof Element) {
        if (event.target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false]), [data-scratch-inspector]")) return;
        if (event.key === " " && event.target.closest("button, a[href]")) return;
      }
      const key = event.key.toLowerCase();
      const button = EMULATOR_BUTTON_KEYS[key];
      if (button) {
        // Space would otherwise scroll the panel.
        event.preventDefault();
        const alreadyHeld = isHeld(button);
        heldKeys.set(event.code || key, button);
        if (!alreadyHeld) void tauriClient.sendEmulatorCommand({ type: "set_button", button, pressed: true });
      }
      const dartIndex = resolveDartShortcut(event.key, stateRef.current.widgetType);
      if (dartIndex !== null) {
        event.preventDefault();
        currentDartIndexRef.current = dartIndex;
        setSelectedDartIndex(dartIndex);
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      const key = event.code || event.key.toLowerCase();
      const button = heldKeys.get(key);
      if (button && heldKeys.delete(key) && !isHeld(button)) {
        void tauriClient.sendEmulatorCommand({ type: "set_button", button, pressed: false });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [scratchWidgetPreview]);

  /**
   * A control the backend refuses must not look like a dead button: the
   * emulator answers `{ok:false,...}` for a command it does not accept, and the
   * panel's own log is the place that shows up.
   */
  function sendRunControl(type: "green_flag" | "stop") {
    const send = () => tauriClient.sendEmulatorCommand({ type });
    const request = type === "green_flag" && !runningProcessWorkspaceMismatch ? withScratchSave(send) : send();
    void request.then(
      (reply) => {
        if (reply?.ok === false) {
          console.error(`emulator refused ${type}`, reply);
        }
      },
      (error) => console.error(`emulator refused ${type}`, error),
    );
  }

  async function applyWidgetPathAndReload(nextPath: string) {
    if (scratchDragging) return;
    await withScratchSave(async () => {
      setEmulatorLogs([]);
      await tauriClient.sendEmulatorCommand({ type: "set_path", path: nextPath });
      await tauriClient.sendEmulatorCommand({ type: "reload_widget" });
      try {
        const nextConfig = await tauriClient.getWidgetConfig("emulator");
        onEmulatorConfigChange(nextConfig);
      } catch {
        // Emulator state still reports reload failures.
      }
      setDartCoords(Array.from({ length: 12 }, () => null));
    });
  }

  /**
   * Retry re-checks the workspace *and* pokes the runtime: re-classifying
   * alone would leave a repaired workspace showing the same stale panel.
   */
  async function retryWorkspaceFault() {
    setRetryingWorkspace(true);
    try {
      const reason = await onRetryWorkspace();
      if (reason) {
        return;
      }
      await applyWidgetPathAndReload(workspacePath);
    } finally {
      setRetryingWorkspace(false);
    }
  }
  async function retryScratchSetup() {
    setRetryingScratchSetup(true);
    try {
      await applyWidgetPathAndReload(workspacePath);
    } finally {
      setRetryingScratchSetup(false);
    }
  }

  /**
   * Hands the fault to the agent as a normal user message, so the run is visible
   * in the transcript and can be stopped the same way as a typed prompt.
   */
  async function askAgentToFixWorkspace() {
    if (!onAskAgentToFix) {
      return;
    }
    setAskingAgentToFix(true);
    try {
      await onAskAgentToFix(workspaceFaultProblems ?? (workspaceFaultReason ? [workspaceFaultReason] : []));
    } finally {
      setAskingAgentToFix(false);
    }
  }

  async function applyParamsAndReload() {
    await applyWidgetParamsAndReload({
      config: widgetConfig,
      store: widgetValuesByConfig,
      onAfterApply: () => {
        setEmulatorLogs([]);
        setDartCoords(Array.from({ length: 12 }, () => null));
      },
    });
  }

  function openCaptureDialog(mode: CaptureMode) {
    setCaptureZoom(mode === "gif" ? 4 : 1);
    setCaptureDialog(mode);
  }

  async function confirmCapture() {
    const mode = captureDialog;
    if (!mode) return;
    setCaptureDialog(null);
    if (mode === "screenshot") {
      await tauriClient.sendEmulatorCommand({ type: "capture_screenshot", zoom: captureZoom });
      return;
    }
    await tauriClient.sendEmulatorCommand({ type: "start_gif_recording", zoom: captureZoom });
  }

  function toCanvasCoord(event: MouseEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const x = Math.floor((event.clientX - rect.left) * scaleX);
    const y = Math.floor((event.clientY - rect.top) * scaleY);
    return { x, y };
  }

  return (
    <section className="flex h-full min-h-0 flex-col bg-[var(--color-emulator-bg)] text-[var(--color-emulator-text)]">
      {deviceActive && scratchRunTarget && (
        <div className="flex shrink-0 items-center gap-1 px-2 py-1" role="group" aria-label="Emulator frame source">
          <button type="button" className={emuToolbarBtn} aria-pressed={frameFeed === "local"} onClick={() => setDeviceTarget(undefined)}>Local preview</button>
          <button type="button" className={emuToolbarBtn} aria-pressed={frameFeed === "device"} onClick={() => setDeviceTarget(scratchRunTarget)}>Device feed</button>
        </div>
      )}
      {showWorkspaceFault && workspaceFaultReason ? (
        <WorkspaceFaultLabel
          reason={workspaceFaultReason}
          problems={workspaceFaultProblems}
          onRetry={retryWorkspaceFault}
          retrying={retryingWorkspace}
          onAskAgentToFix={onAskAgentToFix ? askAgentToFixWorkspace : undefined}
          askingAgent={askingAgentToFix}
        />
      ) : null}
      <div className={cn(
        "relative flex min-h-0 flex-col items-stretch justify-start gap-0 p-0 text-[var(--color-emulator-canvas-hint)]",
        scratchSpriteHostRef ? "overflow-x-hidden overflow-y-auto" : "flex-1 overflow-hidden",
      )}>
        {runningProcessWorkspaceMismatch ? (
          <div
            className={cn(
              "absolute inset-x-3 z-30 mx-auto flex max-w-[440px] items-center gap-3 rounded-lg border border-[rgba(245,158,11,0.42)] bg-[rgba(245,158,11,0.10)] px-3 py-2 text-[var(--color-warning-text)] shadow-lg backdrop-blur-sm",
              gifRecording || gifSaving ? "top-14" : "top-3",
            )}
            role="alert"
          >
            <span className="min-w-0 flex-1 text-xs">Emulator is running a different workspace.</span>
            <button
              type="button"
              className="shrink-0 rounded-md border border-[rgba(245,158,11,0.5)] bg-[rgba(245,158,11,0.14)] px-2 py-1 text-[11px] font-medium text-[var(--color-warning-text)] transition-colors hover:bg-[rgba(245,158,11,0.24)] disabled:cursor-not-allowed disabled:opacity-50"
              disabled={!canReloadCurrentWorkspace || scratchDragging}
              onClick={() => void applyWidgetPathAndReload(workspacePath)}
            >
              Reload current workspace
            </button>
          </div>
        ) : null}
        {frameRenderError ? (
          <div
            className="absolute inset-x-3 top-14 z-30 mx-auto flex max-w-[440px] items-center gap-3 rounded-lg border border-[rgba(245,158,11,0.42)] bg-[rgba(245,158,11,0.10)] px-3 py-2 text-[var(--color-warning-text)] shadow-lg backdrop-blur-sm"
            role="alert"
          >
            <span className="min-w-0 flex-1 text-xs">Preview paused after wake. Retrying frames…</span>
            <button
              type="button"
              className="shrink-0 rounded-md border border-[rgba(245,158,11,0.5)] bg-[rgba(245,158,11,0.14)] px-2 py-1 text-[11px] font-medium text-[var(--color-warning-text)] transition-colors hover:bg-[rgba(245,158,11,0.24)]"
              onClick={retryFrameRenderer}
            >
              Retry preview
            </button>
          </div>
        ) : null}
        {gifRecording || gifSaving ? (
          <div
            className="absolute inset-x-0 top-0 z-20 flex h-11 items-center border-b border-[var(--color-emulator-border)] bg-[color-mix(in_srgb,var(--color-emulator-bg)_94%,black)] shadow-sm"
            role="status"
            aria-live="polite"
          >
            <div className="mx-auto flex w-full max-w-[440px] min-w-0 items-center gap-3 px-3">
              {gifSaving ? (
                <>
                  <LoaderCircle size={15} className="shrink-0 animate-spin text-[var(--color-accent)]" aria-hidden />
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--color-text-strong)]">
                    Saving GIF
                  </span>
                </>
              ) : (
                <>
                  <span className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] font-bold text-red-500">
                    <span className="size-1.5 rounded-full bg-red-500 motion-safe:animate-pulse" aria-hidden />
                    REC
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-3 font-mono text-[11px] tabular-nums">
                      <span className="font-semibold text-[var(--color-text-strong)]">{gifElapsed}</span>
                      <span className="text-[var(--color-text-subtle)]">00:30</span>
                    </div>
                    <div className="mt-1 h-0.5 overflow-hidden bg-[var(--color-zoom-popover-border)]">
                      <div
                        className="h-full bg-red-500 transition-[width] duration-200 ease-linear"
                        style={{ width: `${gifProgress * 100}%` }}
                      />
                    </div>
                  </div>
                  <button
                    type="button"
                    className={cn(emuToolbarIconBtn, "pointer-events-auto size-7 border-red-500/45 text-red-500 hover:bg-red-500/15")}
                    onClick={() => void tauriClient.sendEmulatorCommand({ type: "stop_gif_recording" })}
                    aria-label="Stop GIF recording"
                    title="Stop GIF recording"
                  >
                    <Square size={12} fill="currentColor" aria-hidden />
                  </button>
                </>
              )}
            </div>
          </div>
        ) : null}
        <div className={cn(
          "box-border flex min-h-0 min-w-0 w-full flex-row items-center justify-center gap-2 p-0",
          scratchSpriteHostRef ? "shrink-0" : "flex-1 overflow-hidden",
        )}>
          <div className="flex shrink-0 flex-col items-center gap-2 p-2">
            <div className="emulator-canvas-frame relative">
            <canvas
              ref={canvasRef}
              className="block h-[400px] w-[294px] shrink-0 border-0 bg-black [image-rendering:pixelated]"
              width={CANVAS_BASE_WIDTH}
              height={CANVAS_BASE_HEIGHT}
              onContextMenu={(e) => e.preventDefault()}
              onMouseDown={(event) => {
                if (scratchWidgetPreview) return;
                const coord = toCanvasCoord(event);
                if (!coord) return;
                const dartCoord = toDartCoord(coord.x, coord.y);
                if (!dartCoord) return;
                if (event.button === 0) {
                  const index = currentDartIndexRef.current;
                  void tauriClient.sendEmulatorCommand({
                    type: "throw_dart",
                    index,
                    x: dartCoord.x,
                    y: dartCoord.y,
                  });
                  setDartCoords((prev) => {
                    const next = [...prev];
                    next[index] = { x: dartCoord.x, y: dartCoord.y };
                    return next;
                  });
                } else if (event.button === 2) {
                  const now = Date.now();
                  if (now - lastRightClickMsRef.current < 500) {
                    void tauriClient.sendEmulatorCommand({ type: "clear_darts" });
                    setDartCoords(Array.from({ length: 12 }, () => null));
                    lastRightClickMsRef.current = now;
                    return;
                  }
                  const selectedIndex = currentDartIndexRef.current;
                  setDartCoords((prev) => {
                    const selected = prev[selectedIndex];
                    if (!selected) return prev;
                    void tauriClient.sendEmulatorCommand({
                      type: "remove_dart_at",
                      x: selected.x,
                      y: selected.y,
                    });
                    const next = [...prev];
                    next[selectedIndex] = null;
                    return next;
                  });
                  lastRightClickMsRef.current = now;
                }
              }}
            />
            {venvPreparing ? (
              <div
                className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex items-center gap-2 border-t border-white/10 bg-black/80 px-3 py-2 text-[11px] text-white/95"
                role="status"
                aria-live="polite"
              >
                <span
                  className="inline-block size-3 shrink-0 rounded-full border-2 border-white/25 border-t-white/90"
                  style={{ animation: "composer-send-spin 0.75s linear infinite" }}
                  aria-hidden
                />
                <span className="min-w-0 truncate">{venvPrepMessage}</span>
              </div>
            ) : null}
            {state.widgetType === "scratch" && state.scratchSetupError ? (
              <div
                className="absolute inset-x-3 bottom-3 z-20 rounded-md border border-[var(--color-error-border)] bg-[var(--color-error-bg)] p-3 text-left text-xs text-[var(--color-error-text)] shadow-lg"
                role="alert"
              >
                <div className="font-semibold">Scratch engine setup failed</div>
                <div className="mt-1 break-words">{state.scratchSetupError}</div>
                <button
                  type="button"
                  className={cn(emuToolbarBtn, "mt-2")}
                  disabled={retryingScratchSetup}
                  onClick={() => void retryScratchSetup()}
                >
                  {retryingScratchSetup ? "Retrying…" : "Retry setup"}
                </button>
              </div>
            ) : null}
            {showStaleFrameMarker ? (
              <div
                className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-center gap-2 border-b border-[var(--color-error-border)] bg-[var(--color-error-bg)] px-3 py-1 text-[10px] font-medium uppercase tracking-wide text-[var(--color-error-text)]"
                role="status"
                aria-live="polite"
              >
                Stale frame — workspace no longer runs
              </div>
            ) : null}
            </div>
            <div
              className={cn(
                "shrink-0 flex-row items-center justify-center gap-1.5 pb-0.5 [app-region:no-drag] [-webkit-app-region:no-drag]",
                activeProjectType === "scratch" ? "flex" : "hidden",
              )}
            >
              <button
                type="button"
                className={cn(emuToolbarIconBtn, "h-6 w-6")}
                disabled={!canGreenFlag}
                onClick={() => sendRunControl("green_flag")}
                aria-label="Green flag"
                data-analytics-id="emulator_green_flag"
                data-analytics-area="emulator"
                title="Green flag"
              >
                <Flag size={14} aria-hidden />
              </button>
              <button
                type="button"
                className={cn(emuToolbarIconBtn, "h-6 w-6")}
                disabled={!canControlRun}
                onClick={() => sendRunControl("stop")}
                aria-label="Stop"
                data-analytics-id="emulator_stop"
                data-analytics-area="emulator"
                title="Stop"
              >
                <Square size={12} fill="currentColor" aria-hidden />
              </button>
            </div>
            <div className="box-border m-0 flex w-full max-w-[310px] shrink-0 flex-row items-center justify-center gap-2.5 self-stretch px-1 pb-1 pt-0.5 text-center text-[11px] tabular-nums text-[var(--color-state-line)]">
              {venvPreparing ? (
                <span className="truncate">{venvPrepMessage}</span>
              ) : state.running ? (
                <span>Running</span>
              ) : stoppedWithError ? (
                <span className="font-medium text-[var(--color-error-text)]" title={state.lastError?.trim() || state.status}>
                  Error
                </span>
              ) : (
                <span>Stopped</span>
              )}
              <span>{projectKindLabel}</span>
              <span>FPS C{captureFps} / R{renderFps}</span>
            </div>
          </div>
          <div
            className="flex shrink-0 flex-col flex-nowrap items-center justify-start gap-1.5 border-t-0 p-0 [app-region:no-drag] [-webkit-app-region:no-drag]"
            role="toolbar"
            aria-label="Emulator actions"
          >
            <button
              type="button"
              className={emuToolbarIconBtn}
              disabled={!canStartEmulator || scratchDragging || retryingScratchSetup}
              onClick={() => void applyWidgetPathAndReload(workspacePath)}
              aria-label="Start or reload"
              data-analytics-id="emulator_start_reload"
              data-analytics-area="emulator"
              title="Start / Reload"
            >
              <RotateCw size={16} aria-hidden />
            </button>
            <button
              type="button"
              className={emuToolbarIconBtn}
              disabled={scratchWidgetPreview}
              onClick={() => void tauriClient.sendEmulatorCommand({ type: "set_audio_muted", muted: !state.audioMuted })}
              aria-label={scratchWidgetPreview ? "Widgets are silent" : audioToggleLabel}
              data-analytics-id="emulator_audio_toggle"
              data-analytics-area="emulator"
              title={scratchWidgetPreview ? "Widgets are silent" : audioToggleLabel}
            >
              {state.audioMuted ? <VolumeX size={16} aria-hidden /> : <Volume2 size={16} aria-hidden />}
            </button>
            <button
              type="button"
              className={emuToolbarIconBtn}
              disabled={!frameSize}
              onClick={() => openCaptureDialog("screenshot")}
              aria-label="Capture screenshot"
              data-analytics-id="emulator_capture"
              data-analytics-area="emulator"
              title={
                normalizedWidgetType === "widget"
                  ? "Capture device mockup and widget surface"
                  : "Capture screenshot"
              }
            >
              <Camera size={16} aria-hidden />
            </button>
            <button
              type="button"
              className={cn(
                emuToolbarIconBtn,
                gifRecording && "border-red-500/60 bg-red-500/20 text-red-500 hover:bg-red-500/25"
              )}
              disabled={gifSaving || (!gifRecording && !frameSize)}
              onClick={() => {
                if (gifRecording) {
                  void tauriClient.sendEmulatorCommand({ type: "stop_gif_recording" });
                } else {
                  openCaptureDialog("gif");
                }
              }}
              aria-label={gifSaving ? "Saving GIF" : gifRecording ? "Stop GIF recording" : "Record GIF"}
              aria-pressed={gifRecording}
              data-analytics-id="emulator_record_gif"
              data-analytics-area="emulator"
              title={gifSaving ? "Saving GIF" : gifRecording ? "Stop GIF recording" : "Record GIF"}
            >
              {gifSaving ? (
                <LoaderCircle size={16} className="animate-spin" aria-hidden />
              ) : gifRecording ? (
                <Square size={14} fill="currentColor" aria-hidden />
              ) : (
                <Video size={16} aria-hidden />
              )}
            </button>
            <button
              type="button"
              className={emuToolbarIconBtn}
              onClick={() => setZoomOpen(true)}
              aria-label="Zoom 2x"
              data-analytics-id="emulator_zoom"
              data-analytics-area="emulator"
              title="Zoom 2x"
            >
              <ZoomIn size={16} aria-hidden />
            </button>
            <button
              type="button"
              className={emuToolbarIconBtn}
              onClick={() => setLogsOpen((prev) => !prev)}
              aria-label={logsOpen ? "Hide Python logs" : "Show Python logs"}
              data-analytics-id="emulator_logs_toggle"
              data-analytics-area="emulator"
              title={logsOpen ? "Hide logs" : "Logs"}
            >
              <List size={16} aria-hidden />
            </button>
          </div>
        </div>
        {showParamsPanel ? (
          <div className="mx-3.5 mb-3.5 mt-0">
            <WidgetParamsEditor
              config={widgetConfig}
              store={widgetValuesByConfig}
              onValuesChange={onWidgetValuesChange}
              onApplyReload={applyParamsAndReload}
            />
          </div>
        ) : null}
        {scratchWidgetPreview ? (
          <p className="mb-3.5 px-3 text-center text-xs text-[var(--color-text-muted)]">
            Display-only widget · no darts, buttons, or audio
          </p>
        ) : showDartLegend ? (
          <div
            className="mb-3.5 box-border grid w-full shrink-0 grid-cols-6 justify-items-center gap-2 px-2 pb-2"
            aria-label="Dart indexes"
          >
            {DART_LEGEND_INDEXES.map((idx, legendIndex) => {
              const color = DART_COLORS[idx];
              const isSelected = idx === selectedDartIndex;
              const isPlaced = dartCoords[idx] !== null;
              const useLightText = idx % 4 === 0 || idx % 4 === 1;
              return (
                <button
                  type="button"
                  key={`dart-${idx + 1}`}
                  className={cn(
                    "box-border inline-flex size-[30px] cursor-pointer items-center justify-center justify-self-center rounded-full border border-[var(--color-dart-dot-border)] p-0 text-[11px] font-semibold opacity-35 [image-rendering:pixelated]",
                    useLightText ? "text-[var(--color-dart-dot-fg-light)]" : "text-[var(--color-dart-dot-fg)]",
                    isPlaced && "opacity-100",
                    isSelected && "outline outline-2 outline-offset-2 outline-[var(--color-text-strong)]"
                  )}
                  style={{ backgroundColor: color }}
                  title={`F${legendIndex + 1}${isPlaced ? " • placed" : " • not placed"}${isSelected ? " • selected" : ""}`}
                  onClick={() => {
                    currentDartIndexRef.current = idx;
                    setSelectedDartIndex(idx);
                  }}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>
        ) : null}
        {captureToast ? (
          <div className="absolute bottom-4 left-1/2 z-10 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-stretch overflow-hidden rounded-lg bg-[var(--color-toast-backdrop)] text-xs text-[var(--color-toast-text)]">
            <div className="flex items-center px-3 py-2">
              <span>{captureToast}</span>
            </div>
            {captureFolder && (
              <>
                <div className="w-px bg-[var(--color-toast-border)]"></div>
                <button
                  type="button"
                  className="flex items-center rounded-r-lg border-0 bg-transparent px-3 outline-none transition-colors hover:bg-[rgba(0,0,0,0.15)] active:bg-[rgba(0,0,0,0.25)]"
                  onClick={() => {
                    if (captureFolder) {
                      tauriClient.openCaptureFolder(captureFolder);
                    }
                  }}
                >
                  Show in Folder
                </button>
              </>
            )}
          </div>
        ) : null}
      </div>
      {scratchSpriteHostRef ? <div ref={scratchSpriteHostRef} className="flex min-h-0 flex-[1_0_96px] flex-col empty:hidden" /> : null}
      {zoomOpen ? (
        <div
          className="fixed inset-0 z-[2000] flex items-center justify-center bg-[var(--color-zoom-overlay)]"
          onClick={() => setZoomOpen(false)}
          role="presentation"
        >
          <div
            className="flex max-h-[94vh] w-[min(96vw,1260px)] max-w-[96vw] flex-col overflow-hidden rounded-[10px] border border-[var(--color-zoom-popover-border)] bg-[var(--color-zoom-popover-bg)]"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-label="Zoomed emulator"
          >
            <div className="flex items-center justify-between border-b border-[var(--color-zoom-popover-border)] px-3 py-2.5">
              <strong>Emulator Zoom 2x</strong>
              <button type="button" className={emuToolbarBtn} onClick={() => setZoomOpen(false)}>
                Close
              </button>
            </div>
            <canvas
              ref={zoomCanvasRef}
              className="mx-auto block max-h-[calc(94vh-52px)] max-w-full object-contain [image-rendering:pixelated]"
              width={CANVAS_BASE_WIDTH * 2}
              height={CANVAS_BASE_HEIGHT * 2}
            />
          </div>
        </div>
      ) : null}
      {captureDialog ? (
        <div
          className="fixed inset-0 z-[2100] flex items-center justify-center bg-[var(--color-zoom-overlay)] p-4"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setCaptureDialog(null);
          }}
          role="presentation"
        >
          <div
            className="w-full max-w-sm rounded-lg border border-[var(--color-zoom-popover-border)] bg-[var(--color-zoom-popover-bg)] shadow-[var(--shadow-md)]"
            role="dialog"
            aria-modal="true"
            aria-labelledby="capture-dialog-title"
            onKeyDown={(event) => {
              if (event.key === "Escape") setCaptureDialog(null);
            }}
          >
            <div className="flex items-center justify-between border-b border-[var(--color-zoom-popover-border)] px-4 py-3">
              <h2 id="capture-dialog-title" className="text-sm font-semibold">
                {captureDialog === "gif" ? "Record GIF" : "Capture screenshot"}
              </h2>
              <button
                type="button"
                className={emuToolbarIconBtn}
                onClick={() => setCaptureDialog(null)}
                aria-label="Close"
              >
                <X size={16} aria-hidden />
              </button>
            </div>
            <div className="space-y-4 p-4">
              <div>
                <div className="mb-2 text-xs font-medium text-[var(--color-text-subtle)]">Zoom</div>
                <div className="grid grid-cols-3 overflow-hidden rounded-md border border-[var(--color-zoom-popover-border)]">
                  {CAPTURE_ZOOMS.map((zoom) => (
                    <button
                      key={zoom}
                      type="button"
                      className={cn(
                        "h-9 border-0 bg-transparent text-xs font-semibold text-[var(--color-emulator-text)] transition-colors",
                        zoom !== 1 && "border-l border-l-[var(--color-zoom-popover-border)]",
                        captureZoom === zoom && "bg-[var(--color-emulator-toolbar-bg-hover)] text-[var(--color-text-strong)]"
                      )}
                      aria-pressed={captureZoom === zoom}
                      onClick={() => setCaptureZoom(zoom)}
                    >
                      {zoom}x
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-1.5" aria-live="polite">
                {(frameSize ? captureOutputSizes(captureDialog, frameSize.width, frameSize.height, captureZoom) : []).map(
                  (output) => (
                    <div
                      key={output.label}
                      className="flex items-center justify-between text-xs text-[var(--color-text-subtle)]"
                    >
                      <span>{output.label}</span>
                      <span className="font-mono tabular-nums text-[var(--color-text-strong)]">
                        {output.width} x {output.height}
                      </span>
                    </div>
                  )
                )}
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button type="button" className={emuToolbarBtn} onClick={() => setCaptureDialog(null)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className={cn(emuToolbarBtn, "bg-[var(--color-accent)] text-white")}
                  disabled={!frameSize}
                  onClick={() => void confirmCapture()}
                >
                  {captureDialog === "gif" ? "Start recording" : "Capture"}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
      <div
        className={cn(
          "fixed left-0 top-0 z-[2200] flex h-screen w-[min(540px,90vw)] -translate-x-full flex-col border-r border-[var(--color-zoom-popover-border)] bg-[var(--color-input-bg)] transition-transform duration-[180ms] ease-out",
          logsOpen && "translate-x-0"
        )}
        aria-hidden={!logsOpen}
      >
        <div className="flex items-center justify-between border-b border-[var(--color-zoom-popover-border)] px-3 pb-2.5 pt-6">
          <strong>Python Logs</strong>
          <div className="flex gap-2">
            <button type="button" className={emuToolbarBtn} onClick={() => setLogsPaused((prev) => !prev)}>
              {logsPaused ? "Resume" : "Pause"}
            </button>
            <button type="button" className={emuToolbarBtn} onClick={() => setEmulatorLogs([])}>
              Clear
            </button>
            <button type="button" className={emuToolbarBtn} onClick={() => setLogsOpen(false)}>
              Close
            </button>
          </div>
        </div>
        <div
          className="flex-1 overflow-auto px-2.5 py-2 font-mono text-xs leading-snug [font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace]"
          ref={logsBodyRef}
        >
          {emulatorLogs.length === 0 ? (
            <div className="px-0.5 py-1.5 text-[var(--color-state-line)]">No logs yet.</div>
          ) : (
            emulatorLogs.map((entry) => {
              const bridgeDebug = isBridgeDebugStdout(entry);
              return (
              <div
                key={entry.id}
                title={entry.source}
                className={cn(
                  "break-words border-l-[3px] py-1 pl-2 pr-0.5",
                  entry.source === "stderr" && "border-l-[var(--color-log-stderr)]",
                  entry.source === "stdout" &&
                    !bridgeDebug &&
                    "border-l-[var(--color-log-stdout)]",
                  entry.source === "stdout" && bridgeDebug && "border-l-[var(--color-text-muted)]",
                  entry.source !== "stderr" && entry.source !== "stdout" && "border-l-[var(--color-params-header)]"
                )}
              >
                <span
                  className={cn(
                    "block min-w-0 whitespace-pre-wrap",
                    entry.source === "stderr" && "text-[var(--color-log-stderr)]",
                    entry.source === "stdout" && !bridgeDebug && "text-[var(--color-log-stdout)]",
                    entry.source === "stdout" && bridgeDebug && "text-[var(--color-text-muted)]",
                    entry.source !== "stderr" && entry.source !== "stdout" && "text-[var(--color-log-text)]"
                  )}
                >
                  {entry.text}
                </span>
              </div>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
}
