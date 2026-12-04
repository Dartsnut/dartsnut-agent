export interface EditorSession {
  readonly current: string;
  readonly dirty: boolean;
  readonly saving: boolean;
  readonly error: string | null;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  record(json: string): boolean;
  undo(): string | null;
  redo(): string | null;
  save(write: (json: string) => Promise<void>): Promise<boolean>;
  flush(write: (json: string) => Promise<void>): Promise<boolean>;
}

const messageOf = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);

export function createEditorSession(initial: string, onChange: () => void): EditorSession {
  const history = [initial];
  let position = 0;
  let persisted = initial;
  let error: string | null = null;
  let inFlight: Promise<boolean> | null = null;

  const currentValue = () => history[position];
  const notify = () => onChange();

  const record = (json: string): boolean => {
    if (json === currentValue()) return false;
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

  const save = (write: (json: string) => Promise<void>): Promise<boolean> => {
    if (inFlight) return inFlight;
    const snapshot = currentValue();
    if (snapshot === persisted && error === null) return Promise.resolve(true);

    inFlight = Promise.resolve().then(async () => {
      try {
        await write(snapshot);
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

  const flush = async (write: (json: string) => Promise<void>): Promise<boolean> => {
    while (inFlight || currentValue() !== persisted || error !== null) {
      if (!(await save(write))) return false;
    }
    return true;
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
    undo,
    redo,
    save,
    flush,
  };
}
