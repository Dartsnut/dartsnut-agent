import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createEditorSession, type ScratchDraft } from "./editorSession";
import { readSpriteProperties, updateSpriteProperty } from "./spriteProperties";

it("records off-stage and zero values in one retryable project history", async () => {
  const root = await mkdtemp(join(tmpdir(), "dartsnut-inspector-"));
  const manifest = { targets: [
    { name: "Stage", isStage: true },
    { name: "Cat", x: 200, y: 7, direction: 90, size: 100 },
    { name: "Other", direction: 45 },
  ] };
  const session = createEditorSession(JSON.stringify(manifest), () => {});
  const folder = join(root, "pending");
  const path = join(folder, "project.json");
  const save = ({ projectJson }: ScratchDraft) => writeFile(path, projectJson);
  try {
    expect(updateSpriteProperty(manifest, "Stage", "x", "0")).toBe(false);
    expect(updateSpriteProperty(manifest, "Cat", "x", "")).toBeNull();
    expect(updateSpriteProperty(manifest, "Cat", "x", "1e9999")).toBeNull();
    expect(updateSpriteProperty(manifest, "Cat", "size", "-1")).toBeNull();
    expect(session.record(JSON.stringify(manifest))).toBe(false);

    expect(updateSpriteProperty(manifest, "Cat", "y", "-240.5")).toBe(true);
    session.record(JSON.stringify(manifest));
    expect(updateSpriteProperty(manifest, "Cat", "direction", "0")).toBe(true);
    session.record(JSON.stringify(manifest));
    expect(updateSpriteProperty(manifest, "Cat", "size", "0")).toBe(true);
    session.record(JSON.stringify(manifest));
    expect(readSpriteProperties(JSON.parse(session.undo()!), "Cat")?.size).toBe(100);
    expect(readSpriteProperties(JSON.parse(session.redo()!), "Cat")?.size).toBe(0);

    expect(await session.flush(save)).toBe(false);
    expect(session.dirty).toBe(true);
    await mkdir(folder);
    expect(await session.flush(save)).toBe(true);
    const reopened = JSON.parse(await readFile(path, "utf8"));
    expect(readSpriteProperties(reopened, "Cat")).toEqual({ x: 200, y: -240.5, direction: 0, size: 0, rotationStyle: "all around", visible: true });
    expect(reopened.targets[2]).toEqual({ name: "Other", direction: 45 });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
