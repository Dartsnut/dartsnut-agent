import { describe, expect, it } from "vitest";
import { serialize } from "./edit";
import { readProject } from "./project";
import { addSprite, deleteSprite, renameSprite } from "./sprites";

function fixture() {
  const stage = { name: "Stage", isStage: true, layerOrder: ["Dog", "Cat", "Sprite1"], blocks: {
    target: { opcode: "motion_goto_menu", fields: { TO: ["Cat", null] } },
    text: { opcode: "looks_say", inputs: { MESSAGE: [1, [10, "Cat"]] } },
  } };
  const cat = { name: "Cat", layerOrder: 4, blocks: { hat: { opcode: "event_whenflagclicked", topLevel: true } } };
  const dog = { name: "Dog", layerOrder: 7, costumes: [{ name: "spots", md5ext: "spots.svg" }] };
  const catMonitor = { opcode: "data_variable", spriteName: "Cat", params: { VARIABLE: "life" } };
  const objectMonitor = { opcode: "sensing_of", spriteName: null, params: { OBJECT: "Cat", PROPERTY: "x position" } };
  return { targets: [stage, cat, dog], monitors: [catMonitor, objectMonitor] };
}

describe("sprite edits", () => {
  it("appends a blank sprite with a unique name without shifting existing layers, and reopens it", () => {
    const manifest = fixture();
    const oldTargets = structuredClone(manifest.targets);
    expect(addSprite(manifest)).toBe("Sprite2");
    expect(manifest.targets.slice(0, 3)).toEqual(oldTargets);
    expect(manifest.targets[3]).toMatchObject({ name: "Sprite2", layerOrder: 8 });
    const project = readProject(JSON.parse(serialize(manifest)));
    expect(project.targets[3]).toMatchObject({ name: "Sprite2", isStage: false, blocks: {}, appearances: { entries: [], active: undefined } });
  });

  it("renames authored sprite references without changing identical literal text or draw order", () => {
    const manifest = fixture();
    expect(renameSprite(manifest, "Cat", "Kitten")).toBe(true);
    const reopened = JSON.parse(serialize(manifest));
    expect(reopened.targets.map((target: { name: string }) => target.name)).toEqual(["Stage", "Kitten", "Dog"]);
    expect(reopened.targets[0]).toMatchObject({ layerOrder: ["Dog", "Kitten", "Sprite1"], blocks: {
      target: { fields: { TO: ["Kitten", null] } },
      text: { inputs: { MESSAGE: [1, [10, "Cat"]] } },
    } });
    expect(reopened.monitors).toMatchObject([{ spriteName: "Kitten" }, { spriteName: null, params: { OBJECT: "Kitten" } }]);
  });

  it("removes the sprite and its local monitors, but leaves other targets and assets in place", () => {
    const manifest = fixture();
    expect(deleteSprite(manifest, "Cat")).toBe(true);
    const reopened = JSON.parse(serialize(manifest));
    expect(reopened.targets).toMatchObject([
      { name: "Stage", layerOrder: ["Dog", "Sprite1"] },
      { name: "Dog", layerOrder: 7, costumes: [{ md5ext: "spots.svg" }] },
    ]);
    expect(reopened.monitors).toEqual([{ opcode: "sensing_of", spriteName: null, params: { OBJECT: "Cat", PROPERTY: "x position" } }]);
  });

  it("rejects stage edits and duplicate, reserved, or blank names without altering the draft", () => {
    const manifest = fixture();
    const before = serialize(manifest);
    for (const name of ["Dog", "Stage", "_mouse_", "   "]) {
      expect(renameSprite(manifest, "Cat", name)).toBe(false);
    }
    expect(renameSprite(manifest, "Stage", "Backdrop")).toBe(false);
    expect(deleteSprite(manifest, "Stage")).toBe(false);
    expect(serialize(manifest)).toBe(before);
  });
});
