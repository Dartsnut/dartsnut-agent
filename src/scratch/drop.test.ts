import { describe, expect, it } from "vitest";

import { applyDrop } from "./drop";
import { moveBlockChain, type ScratchBlockRecord, type ScratchManifest } from "./edit";
import { paletteBlockSpec } from "./paletteDefaults";

interface FixtureTarget {
  name: string;
  blocks: Record<string, ScratchBlockRecord>;
}

const fixture = (): ScratchManifest => ({
  targets: [
    { isStage: true, name: "Stage", blocks: {} },
    {
      isStage: false,
      name: "Cat",
      blocks: {
        hat: { opcode: "event_whenflagclicked", next: "move", parent: null, inputs: {}, fields: {}, topLevel: true, x: 24, y: 24 },
        move: { opcode: "motion_movesteps", next: null, parent: "hat", inputs: { STEPS: [1, [4, "10"]] }, fields: {} },
        ifelse: { opcode: "control_if_else", next: null, parent: null, inputs: { SUBSTACK: [2, "show"] }, fields: {}, topLevel: true, x: 400, y: 24 },
        show: { opcode: "looks_show", next: null, parent: "ifelse", inputs: {}, fields: {} },
      },
    },
  ],
});

const blocksOf = (manifest: ScratchManifest): Record<string, ScratchBlockRecord> =>
  (manifest.targets as FixtureTarget[]).find((target) => target.name === "Cat")!.blocks;

describe("applyDrop", () => {
  it("attaches beneath the bar under the pointer", () => {
    const manifest = fixture();
    const id = applyDrop(manifest, "Cat", { opcode: "looks_say" }, "after:hat", { x: 0, y: 0 })!;
    const blocks = blocksOf(manifest);
    expect(blocks[id].parent).toBe("hat");
    expect(blocks[id].next).toBe("move");
    expect(blocks.move.parent).toBe(id);
  });

  it("inserts into the mouth under the pointer", () => {
    const manifest = fixture();
    const id = applyDrop(manifest, "Cat", { opcode: "looks_say" }, "mouth:ifelse:SUBSTACK", { x: 0, y: 0 })!;
    const blocks = blocksOf(manifest);
    expect(blocks.ifelse.inputs.SUBSTACK).toEqual([2, id]);
    expect(blocks[id].next).toBe("show");
  });

  it("puts a reporter into a value slot", () => {
    const manifest = fixture();
    const blocks = blocksOf(manifest);
    blocks.ifelse.inputs.CONDITION = [1, [4, "10"]];
    const id = applyDrop(manifest, "Cat", { opcode: "operator_add" }, "input:ifelse:CONDITION", { x: 0, y: 0 })!;
    expect(blocks.ifelse.inputs.CONDITION).toEqual([3, id, [4, "10"]]);
    expect(blocks[id].parent).toBe("ifelse");
  });

  it("drops a stack where it was released when nothing is under the pointer", () => {
    const manifest = fixture();
    const id = applyDrop(manifest, "Cat", paletteBlockSpec("looks_say"), null, { x: 520, y: 260 })!;
    const block = blocksOf(manifest)[id];
    expect(block.parent).toBeNull();
    expect(block.topLevel).toBe(true);
    expect([block.x, block.y]).toEqual([520, 260]);
    expect(block.inputs.MESSAGE).toEqual([1, [10, "Hello!"]]);
  });

  it("saves a palette menu as a shadow owned by the dropped block", () => {
    const manifest = fixture();
    const id = applyDrop(manifest, "Cat", paletteBlockSpec("motion_goto"), "after:hat", { x: 0, y: 0 })!;
    const blocks = blocksOf(manifest);
    const [kind, shadow] = blocks[id].inputs.TO;
    expect(kind).toBe(1);
    expect(blocks[String(shadow)]).toMatchObject({
      opcode: "motion_goto_menu", parent: id, shadow: true, fields: { TO: ["_random_", null] },
    });
    const reporter = applyDrop(manifest, "Cat", { opcode: "motion_xposition" }, `input:${id}:TO`, { x: 0, y: 0 })!;
    expect(blocks[id].inputs.TO).toEqual([3, reporter, shadow]);
    expect(moveBlockChain(manifest, "Cat", reporter, { kind: "delete" })).toBe(true);
    expect(blocks[id].inputs.TO).toEqual([1, shadow]);
  });

  it("drops a stack rather than losing the block when the target is gone", () => {
    const manifest = fixture();
    const id = applyDrop(manifest, "Cat", { opcode: "looks_say" }, "after:vanished", { x: 10, y: 20 })!;
    expect(blocksOf(manifest)[id].topLevel).toBe(true);
  });
});
