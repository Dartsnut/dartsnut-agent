import { describe, expect, it, vi } from "vitest";
import { createEditorSession } from "./editorSession";

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
};

describe("createEditorSession", () => {
  it("keeps a refused save dirty and retries it successfully", async () => {
    const session = createEditorSession("{\"n\":0}", vi.fn());
    session.record("{\"n\":1}");
    const write = vi.fn()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValue(undefined);

    expect(await session.flush(write)).toBe(false);
    expect(write).toHaveBeenLastCalledWith("{\"n\":1}");
    expect(session.current).toBe("{\"n\":1}");
    expect(session.dirty).toBe(true);
    expect(session.saving).toBe(false);
    expect(session.error).toBe("disk full");

    expect(await session.flush(write)).toBe(true);
    expect(write).toHaveBeenLastCalledWith("{\"n\":1}");
    expect(session.dirty).toBe(false);
    expect(session.error).toBeNull();
  });

  it("persists the latest draft after an edit during a write", async () => {
    const gate = deferred<void>();
    const session = createEditorSession("{\"n\":0}", vi.fn());
    session.record("{\"n\":1}");
    const write = vi.fn(async (json: string) => {
      if (json === "{\"n\":1}") await gate.promise;
    });

    const pending = session.flush(write);
    expect(session.saving).toBe(true);
    session.record("{\"n\":2}");
    gate.resolve();

    expect(await pending).toBe(true);
    expect(write.mock.calls.map(([json]) => json)).toEqual(["{\"n\":1}", "{\"n\":2}"]);
    expect(session.current).toBe("{\"n\":2}");
    expect(session.dirty).toBe(false);
  });

  it("coalesces a pending write and saves edits made during autosave only when flushed again", async () => {
    const gate = deferred<void>();
    const session = createEditorSession("{\"n\":0}", vi.fn());
    session.record("{\"n\":1}");
    const write = vi.fn(async (json: string) => {
      if (json === "{\"n\":1}") await gate.promise;
    });

    const first = session.save(write);
    expect(session.save(write)).toBe(first);
    session.record("{\"n\":2}");
    gate.resolve();
    expect(await first).toBe(true);
    expect(write.mock.calls.map(([json]) => json)).toEqual(["{\"n\":1}"]);
    expect(session.dirty).toBe(true);
    expect(await session.flush(write)).toBe(true);
    expect(write.mock.calls.map(([json]) => json)).toEqual(["{\"n\":1}", "{\"n\":2}"]);
    expect(session.dirty).toBe(false);
  });

  it("supports undo, redo, and exact no-op records", () => {
    const onChange = vi.fn();
    const session = createEditorSession("{\"n\":0}", onChange);

    expect(session.record("{\"n\":0}")).toBe(false);
    expect(session.undo()).toBeNull();
    expect(session.redo()).toBeNull();
    expect(onChange).not.toHaveBeenCalled();

    expect(session.record("{\"n\":1}")).toBe(true);
    expect(session.record("{\"n\":1}")).toBe(false);
    expect(session.canUndo).toBe(true);
    expect(session.canRedo).toBe(false);
    expect(session.undo()).toBe("{\"n\":0}");
    expect(session.dirty).toBe(false);
    expect(session.redo()).toBe("{\"n\":1}");
    expect(session.dirty).toBe(true);
  });

  it("uses persisted content for the dirty check", async () => {
    const session = createEditorSession("{\"n\":0}", vi.fn());
    session.record("{\"n\":1}");
    const write = vi.fn().mockResolvedValue(undefined);
    expect(await session.flush(write)).toBe(true);

    expect(session.undo()).toBe("{\"n\":0}");
    expect(session.record("{\"n\":1}")).toBe(true);
    expect(session.dirty).toBe(false);
    expect(await session.flush(write)).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
  });
});
