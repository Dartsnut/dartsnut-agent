export type ScratchAssetAddition = { name: string; bytesBase64: string };
export type ScratchDraft = { projectJson: string; additions: readonly ScratchAssetAddition[] };
type WriteDraft = (draft: ScratchDraft) => Promise<void>;

export interface EditorSession {
  readonly current: string;
  readonly dirty: boolean;
  readonly saving: boolean;
  readonly error: string | null;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** Record one authored edit. Additions must be immutable and referenced by md5ext. */
  record(json: string, additions?: readonly ScratchAssetAddition[]): boolean;
  /** Read an unsaved asset before falling back to the guarded archive. */
  pendingAsset(name: string): ScratchAssetAddition | undefined;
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
  const { targets } = JSON.parse(projectJson);
  const additions = new Set<ScratchAssetAddition>();
  for (const target of Array.isArray(targets) ? targets : []) {
    for (const list of [target?.costumes, target?.sounds]) {
      for (const asset of Array.isArray(list) ? list : []) {
        const addition = pending.get(asset?.md5ext);
        if (addition) additions.add(addition);
      }
    }
  }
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

  const currentValue = () => history[position];
  const notify = () => onChange();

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
        await write({ projectJson: snapshot, additions });
        // The archive keeps immutable members even when undo drops their manifest entry.
        for (const asset of additions) pendingAssets.delete(asset.name);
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
    while (preparations.size || inFlight || currentValue() !== persisted || error !== null) {
      if (preparations.size) {
        await Promise.allSettled(preparations);
      } else if (!(await save(write))) {
        return false;
      }
    }
    return true;
  };

  const runPending = <T>(operation: () => Promise<T>): Promise<T> => {
    const pending = Promise.resolve().then(operation);
    preparations.add(pending);
    const settled = () => { preparations.delete(pending); };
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
      return error;
    },
    get canUndo() {
      return position > 0;
    },
    get canRedo() {
      return position < history.length - 1;
    },
    record,
    pendingAsset: (name) => pendingAssets.get(name),
    runPending,
    undo,
    redo,
    save,
    flush,
  };
}
