export type ScratchAssetAddition = { name: string; bytesBase64: string };
export type ScratchDraft = { projectJson: string; additions: readonly ScratchAssetAddition[] };
type WriteDraft = (draft: ScratchDraft) => Promise<readonly ScratchAssetAddition[] | void>;

export interface EditorSession {
  readonly current: string;
  readonly dirty: boolean;
  readonly saving: boolean;
  readonly error: string | null;
  readonly paintError: string | null;
  readonly painting: boolean;
  runPaint(operation: () => Promise<boolean>): Promise<boolean>;
  afterPaint<T>(operation: () => T): Promise<T>;
  retryPaint(): void;
  discardPaint(): void;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** Record one authored edit. Additions must be immutable and referenced by md5ext. */
  record(json: string, additions?: readonly ScratchAssetAddition[]): boolean;
  /** Read an unsaved asset before falling back to the guarded archive. */
  pendingAsset(name: string): ScratchAssetAddition | undefined;
  assetAfterSave(name: string): Promise<ScratchAssetAddition | undefined>;
  /** Register async preparation before reading bytes, then record against the latest draft. */
  runPending<T>(operation: () => Promise<T>): Promise<T>;
  undo(): string | null;
  redo(): string | null;
  save(write: WriteDraft): Promise<boolean>;
  flush(write: WriteDraft): Promise<boolean>;
}

export async function runAfterScratchSave<T>(
  flush: (() => Promise<boolean>) | undefined,
  action: () => T | Promise<T>,
): Promise<T | null> {
  if (flush && !(await flush())) return null;
  return action();
}

const messageOf = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);

function referencedAdditions(projectJson: string, pending: ReadonlyMap<string, ScratchAssetAddition>): ScratchAssetAddition[] {
  if (!pending.size) return [];
  const additions = new Set<ScratchAssetAddition>();
  const include = (name: string) => {
    const addition = pending.get(name);
    if (!addition || additions.has(addition)) return;
    additions.add(addition);
    if (name.endsWith(".svg")) {
      // Only bitmap dependencies can be resolved as <image> by the engine.
      const svg = new TextDecoder().decode(Uint8Array.from(atob(addition.bytesBase64), (char) => char.charCodeAt(0)));
      for (const ref of svg.matchAll(/(?:\bxlink:)?\bhref\s*=\s*(['"])([\da-f]{64}\.(?:png|jpe?g|gif|bmp))\1/gi)) include(ref[2]);
    }
  };
  const walk = (value: unknown) => {
    if (typeof value === "string") include(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      if (typeof record.assetId === "string" && typeof record.dataFormat === "string") include(`${record.assetId}.${record.dataFormat}`);
      for (const child of Object.values(record)) walk(child);
    }
  };
  walk(JSON.parse(projectJson));
  return [...additions];
}

export function createEditorSession(initial: string, onChange: () => void): EditorSession {
  const history = [initial];
  const pendingAssets = new Map<string, ScratchAssetAddition>();
  const preparations = new Set<Promise<unknown>>();
  let position = 0;
  let persisted = initial;
  let error: string | null = null;
  let inFlight: Promise<boolean> | null = null;
  const edits: { run: () => Promise<void>; discard?: () => void }[] = [];
  let editing = false;
  let paintError: string | null = null;
  const waiters = new Set<() => void>();

  const currentValue = () => history[position];
  const notify = () => {
    for (const waiter of waiters) waiter();
    waiters.clear();
    onChange();
  };

  function advance() {
    if (editing || paintError !== null) return;
    const next = edits[0];
    if (!next) return;
    editing = true;
    void next.run().finally(() => {
      editing = false;
      if (paintError === null) edits.shift();
      notify();
      advance();
    });
  }

  const runPaint = (operation: () => Promise<boolean>) => new Promise<boolean>((resolve) => {
    edits.push({
      async run() {
        try {
          resolve(await operation());
        } catch (cause) {
          paintError = messageOf(cause);
        }
      },
      discard: () => resolve(false),
    });
    advance();
    notify();
  });

  const afterPaint = <T>(operation: () => T): Promise<T> => new Promise((resolve, reject) => {
    if (!edits.length) {
      resolve(operation());
      return;
    }
    edits.push({ async run() {
      try { resolve(operation()); }
      catch (cause) { reject(cause); }
    } });
  });

  const record = (json: string, additions?: readonly ScratchAssetAddition[]): boolean => {
    if (json === currentValue()) return false;
    for (const asset of additions ?? []) pendingAssets.set(asset.name, asset);
    history.splice(position + 1);
    history.push(json);
    position += 1;
    error = null;
    notify();
    return true;
  };

  const undo = (): string | null => {
    if (position === 0) return null;
    position -= 1;
    error = null;
    notify();
    return currentValue();
  };

  const redo = (): string | null => {
    if (position === history.length - 1) return null;
    position += 1;
    error = null;
    notify();
    return currentValue();
  };

  const save = (write: WriteDraft): Promise<boolean> => {
    if (inFlight) return inFlight;
    const snapshot = currentValue();
    if (snapshot === persisted && error === null) return Promise.resolve(true);

    inFlight = Promise.resolve().then(async () => {
      try {
        const additions = referencedAdditions(snapshot, pendingAssets);
        const retired = await write({ projectJson: snapshot, additions });
        for (const asset of additions) pendingAssets.delete(asset.name);
        for (const asset of retired ?? []) pendingAssets.set(asset.name, asset);
        persisted = snapshot;
        error = null;
        return true;
      } catch (cause: unknown) {
        error = messageOf(cause);
        return false;
      } finally {
        inFlight = null;
        notify();
      }
    });
    notify();
    return inFlight;
  };

  const flush = async (write: WriteDraft): Promise<boolean> => {
    for (;;) {
      if (paintError !== null) return false;
      if (edits.length || preparations.size) {
        await new Promise<void>((resolve) => waiters.add(resolve));
      } else if (inFlight || currentValue() !== persisted || error !== null) {
        if (!(await save(write))) return false;
      } else {
        return true;
      }
    }
  };

  const runPending = <T>(operation: () => Promise<T>): Promise<T> => {
    const pending = Promise.resolve().then(operation);
    preparations.add(pending);
    const settled = () => { preparations.delete(pending); notify(); };
    void pending.then(settled, settled);
    return pending;
  };

  return {
    get current() {
      return currentValue();
    },
    get dirty() {
      return currentValue() !== persisted;
    },
    get saving() {
      return inFlight !== null;
    },
    get error() {
      return paintError ?? error;
    },
    get paintError() {
      return paintError;
    },
    get painting() {
      return edits.some((entry) => entry.discard !== undefined);
    },
    runPaint,
    afterPaint,
    retryPaint() {
      if (paintError === null || editing) return;
      paintError = null;
      advance();
      notify();
    },
    discardPaint() {
      if (paintError === null || editing) return;
      edits.shift()?.discard?.();
      paintError = null;
      advance();
      notify();
    },
    get canUndo() {
      return position > 0 || edits.length > 0;
    },
    get canRedo() {
      return position < history.length - 1;
    },
    record,
    pendingAsset: (name) => pendingAssets.get(name),
    async assetAfterSave(name) {
      await inFlight;
      return pendingAssets.get(name);
    },
    runPending,
    undo,
    redo,
    save,
    flush,
  };
}
