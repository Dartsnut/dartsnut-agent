import { describe, expect, it } from "vitest";
import { changeAppearance, replaceAppearance } from "./appearance";
import { readProject } from "./project";
import { createScratchArtwork } from "./artwork";
import type { ScratchManifest } from "./edit";
import { createEditorSession, type ScratchAssetAddition } from "./editorSession";
import { insertImportedSprite } from "./sprites";

const readAppearances = (manifest: ScratchManifest, name: string) =>
  readProject(manifest).targets.find((target) => target.name === name)!.appearances;

const costume = (name: string, md5ext = "shared.svg") => ({ name, md5ext, assetId: "shared", dataFormat: "svg", bitmapResolution: 2, rotationCenterX: 3, rotationCenterY: 9 });

const project = () => ({ targets: [
  { name: "Stage", isStage: true, currentCostume: 0, costumes: [costume("Day"), costume("Night", "night.png")], blocks: {} },
  { name: "Bird", currentCostume: 1, costumes: [costume("Day"), costume("Fly"), costume("Land")], blocks: {} },
  { name: "Cat", currentCostume: 0, costumes: [costume("Day"), costume("Fly")], blocks: {} },
] });

const menu = (opcode: string, field: string, name: string) => ({ opcode, fields: { [field]: [name, null] } });

describe("authored appearances", () => {
  it("renames only the owning sprite’s costume references and updates backdrop references across the project", () => {
    const manifest = project();
    const costumeMenu = menu("looks_costume", "COSTUME", "DAY");
    const costumeOther = menu("looks_costume", "COSTUME", "Day");
    const unrelated = menu("event_whenbroadcastreceived", "BROADCAST_OPTION", "Day");
    const backdropMenu = menu("looks_backdrops", "BACKDROP", "Day");
    const backdropHat = menu("event_whenbackdropswitchesto", "BACKDROP", " day ");
    const backdropLiteral = { opcode: "looks_switchbackdroptoandwait", inputs: { BACKDROP: [3, "reporter", [10, "dAy"]] } };
    Object.assign(manifest.targets[1].blocks, { costumeMenu, unrelated, backdropHat });
    Object.assign(manifest.targets[2].blocks, { costumeOther, backdropMenu, backdropLiteral });
    expect(changeAppearance(manifest, readAppearances(manifest, "Bird").entries[0], { type: "rename", name: "fly" })).toBe("fly 2");
    expect(changeAppearance(manifest, readAppearances(manifest, "Stage").entries[0], { type: "rename", name: "Morning" })).toBe("Morning");
    expect(costumeMenu.fields.COSTUME).toEqual(["fly 2", null]);
    expect(costumeOther.fields.COSTUME).toEqual(["Day", null]);
    expect(unrelated.fields.BROADCAST_OPTION).toEqual(["Day", null]);
    expect(backdropMenu.fields.BACKDROP).toEqual(["Morning", null]);
    expect(backdropHat.fields.BACKDROP).toEqual(["Morning", null]);
    expect(backdropLiteral.inputs.BACKDROP).toEqual([3, "reporter", [10, "Morning"]]);
  });

  it("keeps the active appearance through reorder and selects a neighbour on active deletion", () => {
    const manifest = project();
    const bird = () => readAppearances(manifest, "Bird");
    changeAppearance(manifest, bird().entries[0], { type: "move", by: 1 });
    expect(bird().entries.map((entry) => entry.name)).toEqual(["Fly", "Day", "Land"]);
    expect(bird().active?.name).toBe("Fly");
    expect(changeAppearance(manifest, bird().entries[0], { type: "delete" })).toBe("Day");
    expect(bird().active?.name).toBe("Day");
    changeAppearance(manifest, bird().entries[1], { type: "delete" });
    expect(changeAppearance(manifest, bird().entries[0], { type: "delete" })).toBe(false);
    expect(bird().active?.name).toBe("Day");
  });

  it("does not paint a replacement entry when history changes during image encoding", async () => {
    let manifest = project();
    const session = createEditorSession(JSON.stringify(manifest), () => undefined);
    const edit = <T>(change: (draft: ScratchManifest) => T, additions?: readonly ScratchAssetAddition[]): T => {
      const result = change(manifest);
      if (result !== false && result !== null) session.record(JSON.stringify(manifest), additions);
      return result;
    };
    const artwork = createScratchArtwork({
      identity: { projectId: "test", fileName: "test.sb3" },
      session,
      getManifest: () => manifest,
      edit,
      isLocked: () => false,
      read: async () => ({ ok: true, dataFormat: "svg", bytesBase64: "PHN2Zy8+" }),
      prepare: async () => ({ ok: true, asset: { name: "Painted", md5ext: "new.svg", assetId: "new", dataFormat: "svg" } }),
    });
    const first = readAppearances(manifest, "Bird").entries[0];
    edit((draft) => changeAppearance(draft, first, { type: "duplicate" }));
    const duplicate = readAppearances(manifest, "Bird").entries[3];
    const pending = artwork.replace(duplicate, {
      fileName: "Painted.svg",
      bytes: async () => new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>'),
    });
    manifest = JSON.parse(session.undo()!);
    manifest = JSON.parse(session.redo()!);
    expect(await pending).toBe(false);
    expect(readAppearances(manifest, "Bird").entries[3].memberName).toBe("shared.svg");
  });

  it("keeps a copied costume independent from its original and the destination's active appearance", () => {
    const manifest = project();
    const bird = readAppearances(manifest, "Bird");
    expect(changeAppearance(manifest, bird.entries[0], { type: "copy", targetName: "Stage" })).toBe(false);
    expect(changeAppearance(manifest, bird.entries[0], { type: "copy", targetName: "Cat" })).toBe("Day 2");
    const cat = readAppearances(manifest, "Cat");
    expect(cat.active?.name).toBe("Day");
    expect(cat.entries[2]).toMatchObject({ name: "Day 2", memberName: "shared.svg", bitmapResolution: 2, rotationCenterX: 3, rotationCenterY: 9 });
    changeAppearance(manifest, cat.entries[2], { type: "rename", name: "Perch" });
    replaceAppearance(manifest, cat.entries[2], { name: "Perch", assetId: "new", dataFormat: "png", md5ext: "new.png" });
    expect(readAppearances(manifest, "Cat").entries[2]).toMatchObject({ name: "Perch", memberName: "new.png" });
    expect(readAppearances(manifest, "Bird").entries[0]).toMatchObject({ name: "Day", memberName: "shared.svg" });
  });

  it("imports a duplicate sprite into the latest authored state, keeping both scripts through undo and reopen", async () => {
    const manifest = project();
    const session = createEditorSession(JSON.stringify(manifest), () => undefined);
    const target = {
      name: "Bird", isStage: false,
      blocks: {
        z: { opcode: "event_whenflagclicked" },
        a: { opcode: "sensing_touchingobjectmenu", fields: { TOUCHINGOBJECTMENU: ["Bird", null] } },
      },
      costumes: [costume("Day", "imported.svg")],
      sounds: [{ name: "Click", md5ext: "click.wav" }],
      currentCostume: 0,
    };
    let finishPrepare!: (sprite: typeof target) => void;
    const prepare = new Promise<typeof target>((resolve) => { finishPrepare = resolve; });
    const pending = session.runPending(async () => {
      const name = insertImportedSprite(manifest, await prepare);
      session.record(JSON.stringify(manifest), [{ name: "imported.svg", bytesBase64: "PHN2Zy8+" }]);
      return name;
    });
    Object.assign(manifest.targets[1].blocks, { pending: { opcode: "event_whenflagclicked", x: 17 } });
    session.record(JSON.stringify(manifest));
    finishPrepare(target);
    expect(await pending).toBe("Bird 2");
    const undone = JSON.parse(session.undo()!);
    expect(undone.targets.map((entry: { name: string }) => entry.name)).toEqual(["Stage", "Bird", "Cat"]);
    expect(undone.targets[1].blocks.pending.x).toBe(17);
    session.redo();
    let reopened;
    await session.flush(async (draft) => { reopened = JSON.parse(draft.projectJson); });
    expect(reopened).toMatchObject({ targets: [
      { name: "Stage" }, { name: "Bird", blocks: { pending: { x: 17 } } }, { name: "Cat" },
      { name: "Bird 2", blocks: { a: { fields: { TOUCHINGOBJECTMENU: ["Bird 2", null] } } }, sounds: [{ name: "Click", md5ext: "click.wav" }] },
    ] });
    expect(Object.keys(reopened!.targets[3].blocks)).toEqual(["z", "a"]);
  });

  it("keeps a duplicated appearance independent through cross-edit undo, failed save and reopen", async () => {
    const manifest = project();
    const session = createEditorSession(JSON.stringify(manifest), () => undefined);
    const bird = () => readAppearances(manifest, "Bird");
    const snapshot = () => JSON.stringify(manifest);
    Object.assign(manifest.targets[1].blocks, { z: { opcode: "event_whenflagclicked" } });
    session.record(snapshot());
    expect(changeAppearance(manifest, bird().entries[0], { type: "duplicate" })).toBe("Day 2");
    session.record(snapshot());
    const duplicate = bird().entries[3];
    const revised = { name: "test", assetId: "new", dataFormat: "svg", md5ext: "new.svg" };
    expect(replaceAppearance(manifest, duplicate, revised)).toBe(true);
    session.record(snapshot(), [{ name: "new.svg", bytesBase64: "PHN2Zy8+" }]);
    expect(bird().entries[0].memberName).toBe("shared.svg");
    expect(readAppearances(JSON.parse(session.undo()!), "Bird").entries[3].memberName).toBe("shared.svg");
    expect(readAppearances(JSON.parse(session.undo()!), "Bird").entries.map((entry) => entry.name)).toEqual(["Day", "Fly", "Land"]);
    session.undo();
    expect(JSON.parse(session.current).targets[1].blocks).toEqual({});
    session.redo();
    session.redo();
    session.redo();
    expect(await session.flush(async () => { throw new Error("Disk full"); })).toBe(false);
    expect(session.pendingAsset("new.svg")?.bytesBase64).toBe("PHN2Zy8+");
    let persisted = "";
    expect(await session.flush(async ({ projectJson }) => { persisted = projectJson; })).toBe(true);
    const reopened = JSON.parse(persisted);
    expect(reopened.targets[1].blocks.z.opcode).toBe("event_whenflagclicked");
    expect(readAppearances(reopened, "Bird").entries[3]).toMatchObject({ name: "Day 2", memberName: "new.svg", bitmapResolution: 2, rotationCenterX: 3, rotationCenterY: 9 });
    expect(readAppearances(reopened, "Stage").entries[1].memberName).toBe("night.png");
    expect(reopened.targets[1].costumes[3]).not.toHaveProperty("bytesBase64");
  });
});
