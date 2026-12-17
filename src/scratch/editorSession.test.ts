import { describe, expect, it } from "vitest";
import { createEditorSession, runAfterScratchSave, type ScratchDraft } from "./editorSession";

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
};

describe("createEditorSession", () => {
  it("flushes an import and newer scripts after an autosave, then saves undo and redo", async () => {
    const draft = (x: number, hasCostume = false) => JSON.stringify({
      targets: [{ x, costumes: hasCostume ? [{ md5ext: "hero.svg" }] : [] }],
    });
    const asset = { name: "hero.svg", bytesBase64: "PHN2Zy8+" };
    const session = createEditorSession(draft(0), () => {});
    const firstWrite = deferred<void>();
    const fileRead = deferred<void>();
    let reopened = draft(0);
    const members = new Map<string, string>();
    const write = async ({ projectJson, additions }: ScratchDraft) => {
      if (projectJson === draft(1)) await firstWrite.promise;
      for (const member of additions) members.set(member.name, member.bytesBase64);
      reopened = projectJson;
    };

    session.record(draft(1));
    const autosave = session.save(write);
    void session.runPending(async () => {
      await fileRead.promise;
      const latest = JSON.parse(session.current);
      latest.targets[0].costumes.push({ md5ext: asset.name });
      session.record(JSON.stringify(latest), [asset]);
    });
    session.record(draft(2));
    const flushed = session.flush(write);
    firstWrite.resolve();
    await autosave;
    expect(reopened).toBe(draft(1));
    fileRead.resolve();
    expect(await flushed).toBe(true);
    expect(reopened).toBe(draft(2, true));
    expect(members.get(asset.name)).toBe("PHN2Zy8+");

    session.undo();
    expect(await session.flush(write)).toBe(true);
    expect(reopened).toBe(draft(2));
    session.redo();
    expect(await session.flush(write)).toBe(true);
    expect(reopened).toBe(draft(2, true));
    expect(members.get(asset.name)).toBe("PHN2Zy8+");
  });

  it("blocks deployment after a failed asset write, then deploys the latest draft on retry", async () => {
    const initial = '{"targets":[{"name":"Stage","sounds":[]}]}';
    const imported = '{"targets":[{"name":"Stage","sounds":[{"md5ext":"hit.wav"}]}]}';
    const edited = '{"targets":[{"name":"Stage","sounds":[{"md5ext":"hit.wav"}],"blocks":{"flag":{}}}]}';
    const asset = { name: "hit.wav", bytesBase64: "UklGRjAwMDBXQVZF" };
    const session = createEditorSession(initial, () => {});
    const gate = deferred<void>();
    let writable = false;
    let archive: ScratchDraft = { projectJson: initial, additions: [] };
    const write = async (draft: ScratchDraft) => {
      await gate.promise;
      if (!writable) throw new Error("disk full");
      archive = draft;
    };
    const deploy = () => runAfterScratchSave(() => session.flush(write), () => archive);

    session.record(imported, [asset]);
    const deploying = deploy();
    session.record(edited);
    gate.resolve();
    expect(await deploying).toBeNull();
    expect(archive.projectJson).toBe(initial);
    expect(session.current).toBe(edited);
    expect(session.pendingAsset(asset.name)).toEqual(asset);
    expect(session.error).toBe("disk full");

    writable = true;
    expect(await deploy()).toEqual({ projectJson: edited, additions: [asset] });
    expect(session.dirty).toBe(false);
    expect(session.error).toBeNull();
  });

  it("supports undo, redo, and exact no-op records", () => {
    const session = createEditorSession("{\"n\":0}", () => {});

    expect(session.record("{\"n\":0}")).toBe(false);
    expect(session.undo()).toBeNull();
    expect(session.redo()).toBeNull();

    expect(session.record("{\"n\":1}")).toBe(true);
    expect(session.record("{\"n\":1}")).toBe(false);
    expect(session.canUndo).toBe(true);
    expect(session.canRedo).toBe(false);
    expect(session.undo()).toBe("{\"n\":0}");
    expect(session.dirty).toBe(false);
    expect(session.redo()).toBe("{\"n\":1}");
    expect(session.dirty).toBe(true);
  });

  it("leaves an unopened-for-edit archive alone and does not rewrite a return to the saved draft", async () => {
    const session = createEditorSession("{\"n\":0}", () => {});
    const readOnly = async () => { throw new Error("unexpected archive rewrite"); };
    expect(await session.flush(readOnly)).toBe(true);

    session.record("{\"n\":1}");
    expect(await session.flush(async () => {})).toBe(true);
    session.undo();
    session.redo();
    expect(await session.flush(readOnly)).toBe(true);
  });
});
