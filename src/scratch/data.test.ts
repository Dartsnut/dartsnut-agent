import { describe, expect, it } from "vitest";

import { createData, dataReferences, deleteData, renameData, scratchDataOf } from "./data";
import { serialize } from "./edit";

const dataOf = (target: unknown, id: string) => scratchDataOf(target).find((entry) => entry.id === id)!;

describe("Scratch data declarations", () => {
  it("persists initial values and rejects names which overlap in scope", () => {
    const stage = { name: "Stage", isStage: true, variables: { bank: ["bank", 42, true] } };
    const cat = { name: "Cat" };
    const dog = { name: "Dog", variables: { level: ["level", "boss"] } };
    const manifest = { targets: [cat, stage, dog] };

    expect(createData(manifest, "Cat", "variable", "bank")).toBeNull();
    expect(createData(manifest, "Stage", "variable", "level")).toBeNull();
    expect(createData(manifest, "Cat", "list", " ")).toBeNull();
    const variableId = createData(manifest, "Cat", "variable", "level")!;
    const listId = createData(manifest, "Cat", "list", "bank")!;
    expect(variableId).not.toBe(listId);

    const reopened = JSON.parse(serialize(manifest));
    expect(dataOf(reopened.targets[0], variableId)).toMatchObject({ name: "level", value: 0, owner: "Cat", isStage: false });
    expect(dataOf(reopened.targets[0], listId)).toMatchObject({ name: "bank", value: [] });
    expect(reopened.targets[1].variables.bank).toEqual(["bank", 42, true]);
    expect(reopened.targets[2].variables.level).toEqual(["level", "boss"]);
  });

  it("renames fields, standalone reporters, and obscured shadows by their actual binding", () => {
    const stage = { name: "Stage", isStage: true, variables: { points: ["score", 9, true] } };
    const cat = { name: "Cat", blocks: {
      set: { opcode: "data_setvariableto", fields: { VARIABLE: ["stale name", "points", "preserve"] }, inputs: { VALUE: [3, [12, "score", "points"], [1, [12, "score", null]]] } },
      loose: [12, "score", "points", 8, 10],
    } };
    const dog = { name: "Dog", variables: { local: ["score", 7] }, blocks: {
      local: { opcode: "looks_say", inputs: { MESSAGE: [2, [12, "score", null]] } },
      global: { opcode: "looks_say", inputs: { MESSAGE: [2, [12, "score", "points"]] } },
    } };
    const monitor = { id: "points", opcode: "data_variable", params: { VARIABLE: "score" }, visible: true, x: 12 };
    const manifest = { targets: [stage, cat, dog], monitors: [monitor] };
    const points = dataOf(stage, "points");

    expect(dataReferences(manifest, points)).toBe(3);
    expect(renameData(manifest, points, "total")).toBe(true);
    expect(stage.variables.points).toEqual(["total", 9, true]);
    expect(cat.blocks.set.fields.VARIABLE).toEqual(["total", "points", "preserve"]);
    expect(cat.blocks.set.inputs.VALUE).toEqual([3, [12, "total", "points"], [1, [12, "total", null]]]);
    expect(cat.blocks.loose).toEqual([12, "total", "points", 8, 10]);
    expect(dog.blocks.local.inputs.MESSAGE).toEqual([2, [12, "score", null]]);
    expect(dog.blocks.global.inputs.MESSAGE).toEqual([2, [12, "total", "points"]]);
    expect(monitor).toMatchObject({ params: { VARIABLE: "total" }, visible: true, x: 12 });
  });

  it("preserves missing list references after delete and recreation", () => {
    const cat = { name: "Cat", lists: { turns: ["turns", [1, "late"]] }, blocks: {
      add: { opcode: "data_addtolist", fields: { LIST: ["turns", null] } },
      say: { opcode: "looks_say", inputs: { MESSAGE: [2, [13, "turns", "turns"]] } },
    } };
    const dog = { name: "Dog", blocks: { loose: [13, "turns", "turns", 3, 4] } };
    const manifest = { targets: [cat, dog], monitors: [
      { id: "turns", opcode: "data_listcontents", params: { LIST: "turns" } },
      { id: "timer", opcode: "sensing_timer", params: {} },
    ] };
    const turns = dataOf(cat, "turns");

    expect(dataReferences(manifest, turns)).toBe(2);
    expect(renameData(manifest, turns, "turn log")).toBe(true);
    expect(cat.lists.turns).toEqual(["turn log", [1, "late"]]);
    expect(deleteData(manifest, turns)).toBe(true);
    const replacement = createData(manifest, "Cat", "list", "turn log")!;
    expect(replacement).not.toBe(turns.id);
    expect(dataReferences(manifest, dataOf(cat, replacement))).toBe(0);
    expect(cat.blocks.add.fields.LIST).toEqual(["turn log", "turns"]);
    expect(cat.blocks.say.inputs.MESSAGE).toEqual([2, [13, "turn log", "turns"]]);
    expect(dog.blocks.loose).toEqual([13, "turns", "turns", 3, 4]);
    expect(manifest.monitors.map(({ id }) => id)).toEqual(["timer"]);
  });
});
