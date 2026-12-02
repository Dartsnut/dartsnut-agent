import { describe, expect, it } from "vitest";

import type { ScratchData } from "./data";
import { dataPaletteBlocks, flyoutOpcodes, paletteBlockSpec } from "./paletteDefaults";

const score: ScratchData = { kind: "variable", id: "score-id", name: "Score", value: 0, owner: "Stage", isStage: true };
const lives: ScratchData = { kind: "variable", id: "lives-id", name: "Lives", value: 3, owner: "Cat", isStage: false };
const levels: ScratchData = { kind: "list", id: "levels-id", name: "Levels", value: [], owner: "Stage", isStage: true };
const badges: ScratchData = { kind: "list", id: "badges-id", name: "Badges", value: [], owner: "Cat", isStage: false };

const opcodes = flyoutOpcodes();

describe("the data palette", () => {
  it("offers bound reporters per entry and operations in classic order", () => {
    const blocks = dataPaletteBlocks(opcodes, [levels, score, lives, badges]);
    expect(blocks.map((block) => block.opcode)).toEqual([
      "data_variable", "data_variable", "data_setvariableto", "data_changevariableby",
      "data_listcontents", "data_listcontents", "data_addtolist", "data_deleteoflist", "data_deletealloflist",
      "data_insertatlist", "data_replaceitemoflist", "data_itemoflist", "data_itemnumoflist",
      "data_lengthoflist", "data_listcontainsitem",
    ]);
    expect(blocks.slice(0, 4).map((block) => block.fields?.VARIABLE)).toEqual([
      ["Lives", "lives-id"], ["Score", "score-id"], ["Lives", "lives-id"], ["Lives", "lives-id"],
    ]);
    expect(blocks.slice(4).map((block) => block.fields?.LIST)).toEqual([
      ["Badges", "badges-id"], ["Levels", "levels-id"], ...Array.from({ length: 9 }, () => ["Badges", "badges-id"]),
    ]);
  });

  it("offers only available opcodes for the kinds in scope", () => {
    expect(dataPaletteBlocks(opcodes, [])).toEqual([]);
    expect(dataPaletteBlocks(opcodes, [score]).map((block) => block.opcode)).toEqual([
      "data_variable", "data_setvariableto", "data_changevariableby",
    ]);
    expect(dataPaletteBlocks(["data_showlist", "data_itemoflist", "data_variable"], [levels])).toEqual([
      { opcode: "data_itemoflist", fields: { LIST: ["Levels", "levels-id"] }, inputs: { INDEX: [1, [7, "1"]] }, shadows: {} },
    ]);
  });

  it("starts statements and reporters with native literal shadows", () => {
    expect(paletteBlockSpec("data_setvariableto", score).inputs).toEqual({ VALUE: [1, [10, "0"]] });
    expect(paletteBlockSpec("data_changevariableby", score).inputs).toEqual({ VALUE: [1, [4, "1"]] });
    expect(paletteBlockSpec("data_insertatlist", levels).inputs).toEqual({ ITEM: [1, [10, "thing"]], INDEX: [1, [7, "1"]] });
    expect(paletteBlockSpec("data_itemnumoflist", levels).inputs).toEqual({ ITEM: [1, [10, "thing"]] });
  });
});
