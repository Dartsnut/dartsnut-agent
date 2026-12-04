import { describe, expect, it } from "vitest";

import {
  appendBlock,
  deleteBlock,
  insertIntoMouth,
  insertReporterIntoInput,
  insertTopLevel,
  moveBlockChain,
  moveBlockChainToSprite,
  renameParameter,
  serialize,
  setField,
  setInputValue,
  type ScratchBlockRecord,
  type ScratchManifest,
} from "./edit";
import { readProject } from "./project";

/**
 * A sprite with one stack — hat, move, turn — and an `if/else` holding a mouth,
 * so every attachment an edit can meet is present: a head, a `next`, and a
 * statement input.
 */
function fixture(): ScratchManifest {
  return {
    targets: [
      { isStage: true, name: "Stage", blocks: {} },
      {
        isStage: false,
        name: "Cat",
        blocks: {
          hat: { opcode: "event_whenflagclicked", next: "move", parent: null, inputs: {}, fields: {}, topLevel: true, x: 24, y: 24 },
          move: { opcode: "motion_movesteps", next: "turn", parent: "hat", inputs: { STEPS: [1, [4, "10"]] }, fields: {}, topLevel: false },
          turn: { opcode: "motion_turnright", next: null, parent: "move", inputs: { DEGREES: [1, [4, "15"]] }, fields: {} },
          ifelse: {
            opcode: "control_if_else",
            next: null,
            parent: null,
            topLevel: true,
            x: 400,
            y: 24,
            inputs: { CONDITION: [2, "lt"], SUBSTACK: [2, "show"], SUBSTACK2: [2, "hide"] },
            fields: {},
          },
          lt: { opcode: "operator_lt", next: null, parent: "ifelse", inputs: {}, fields: {} },
          show: { opcode: "looks_show", next: null, parent: "ifelse", inputs: {}, fields: {} },
          hide: { opcode: "looks_hide", next: null, parent: "ifelse", inputs: {}, fields: {} },
        },
      },
    ],
    meta: { semver: "3.0.0" },
  };
}

interface FixtureTarget {
  name: string;
  blocks: Record<string, ScratchBlockRecord>;
}

const blocksOf = (manifest: ScratchManifest, name = "Cat"): Record<string, ScratchBlockRecord> =>
  (manifest.targets as FixtureTarget[]).find((target) => target.name === name)!.blocks;

describe("appendBlock", () => {
  it("hangs a block beneath the one it is dropped on and takes over what followed", () => {
    const manifest = fixture();
    const id = appendBlock(manifest, "Cat", "move", { opcode: "looks_say" })!;
    const blocks = blocksOf(manifest);
    expect(blocks[id].parent).toBe("move");
    expect(blocks[id].next).toBe("turn");
    expect(blocks.move.next).toBe(id);
    expect(blocks.turn.parent).toBe(id);
    // the stack reads hat → move → new → turn, and the view agrees
    expect(Object.keys(readProject(manifest).targets[1].blocks)).toContain(id);
  });

  it("appends at the end of a stack, leaving a null next", () => {
    const manifest = fixture();
    const id = appendBlock(manifest, "Cat", "turn", { opcode: "looks_say" })!;
    expect(blocksOf(manifest)[id].next).toBeNull();
    expect(blocksOf(manifest).turn.next).toBe(id);
  });

  it("refuses a block that is not in the target", () => {
    expect(appendBlock(fixture(), "Cat", "nope", { opcode: "looks_say" })).toBeNull();
  });
});
describe("insertReporterIntoInput", () => {
  it("writes a reporter into a literal value slot and keeps its shadow", () => {
    const manifest = fixture();
    const id = insertReporterIntoInput(manifest, "Cat", "turn", "DEGREES", { opcode: "operator_add" })!;
    const blocks = blocksOf(manifest);
    expect(blocks.turn.inputs.DEGREES).toEqual([3, id, [4, "15"]]);
    expect(blocks[id].parent).toBe("turn");
  });

  it("replaces an existing reporter instead of leaving it in the file", () => {
    const manifest = fixture();
    const first = insertReporterIntoInput(manifest, "Cat", "turn", "DEGREES", { opcode: "operator_add" })!;
    const second = insertReporterIntoInput(manifest, "Cat", "turn", "DEGREES", { opcode: "operator_subtract" })!;
    const blocks = blocksOf(manifest);
    expect(blocks.turn.inputs.DEGREES?.[1]).toBe(second);
    expect(blocks[first]).toBeUndefined();
  });
});


it("replaces a nested reporter in a value slot", () => {
  const manifest = fixture();
  const first = insertReporterIntoInput(manifest, "Cat", "ifelse", "CONDITION", { opcode: "operator_lt" })!;
  const second = insertReporterIntoInput(manifest, "Cat", first, "OPERAND1", { opcode: "operator_add" });
  const blocks = blocksOf(manifest);
  expect(blocks[first].inputs.OPERAND1?.[1]).toBe(second);
  expect(blocks.ifelse.inputs.CONDITION?.[1]).toBe(first);
});

describe("moving existing block chains", () => {
  it("moves a middle suffix without duplicating its successor or losing the destination continuation", () => {
    const manifest = fixture();
    const blocks = blocksOf(manifest);
    blocks.ifelse.next = "after";
    blocks.after = { opcode: "looks_hide", parent: "ifelse", next: null, inputs: {}, fields: {} };
    expect(moveBlockChain(manifest, "Cat", "move", { kind: "after", blockId: "ifelse" })).toBe(true);
    expect(blocks.hat.next).toBeNull();
    expect(blocks.ifelse.next).toBe("move");
    expect(blocks.move).toMatchObject({ parent: "ifelse", next: "turn", inputs: { STEPS: [1, [4, "10"]] } });
    expect(blocks.turn).toMatchObject({ parent: "move", next: "after" });
    expect(blocks.after.parent).toBe("turn");
  });

  it("moves a mouth's contents out, then inserts them ahead of a different mouth's contents", () => {
    const manifest = fixture();
    const blocks = blocksOf(manifest);
    expect(moveBlockChain(manifest, "Cat", "show", { kind: "free", x: 180, y: 220 })).toBe(true);
    expect(blocks.ifelse.inputs.SUBSTACK).toBeUndefined();
    expect(blocks.show).toMatchObject({ parent: null, topLevel: true, x: 180, y: 220 });
    expect(moveBlockChain(manifest, "Cat", "show", { kind: "mouth", blockId: "ifelse", inputName: "SUBSTACK2" })).toBe(true);
    expect(blocks.ifelse.inputs.SUBSTACK2).toEqual([2, "show"]);
    expect(blocks.show).toMatchObject({ parent: "ifelse", topLevel: false, next: "hide" });
    expect(blocks.hide.parent).toBe("show");
  });

  it("rejects dropping a stack into its own nested blocks without changing the manifest", () => {
    const manifest = fixture();
    const before = serialize(manifest);
    expect(moveBlockChain(manifest, "Cat", "ifelse", { kind: "after", blockId: "show" })).toBe(false);
    expect(serialize(manifest)).toBe(before);
  });

  it("deletes just the carried suffix, not its predecessor or a block named in literal text", () => {
    const manifest = fixture();
    const blocks = blocksOf(manifest);
    blocks.move.inputs.STEPS = [1, [10, "ifelse"]];
    expect(moveBlockChain(manifest, "Cat", "move", { kind: "delete" })).toBe(true);
    expect(blocks.move).toBeUndefined();
    expect(blocks.turn).toBeUndefined();
    expect(blocks.hat.next).toBeNull();
    expect(blocks.ifelse.inputs.SUBSTACK).toEqual([2, "show"]);
  });

  it("restores the original shadow and retains the destination shadow when moving a reporter", () => {
    const manifest = fixture();
    const blocks = blocksOf(manifest);
    const reporter = insertReporterIntoInput(manifest, "Cat", "move", "STEPS", { opcode: "operator_add" })!;
    expect(moveBlockChain(manifest, "Cat", reporter, { kind: "input", blockId: "turn", inputName: "DEGREES" })).toBe(true);
    expect(blocks.move.inputs.STEPS).toEqual([1, [4, "10"]]);
    expect(blocks.turn.inputs.DEGREES).toEqual([3, reporter, [4, "15"]]);
    expect(blocks[reporter].parent).toBe("turn");
  });

  it("leaves the manifest unchanged when returning a reporter to its source slot", () => {
    const manifest = fixture();
    const reporter = insertReporterIntoInput(manifest, "Cat", "move", "STEPS", { opcode: "operator_add" })!;
    const before = serialize(manifest);
    expect(moveBlockChain(manifest, "Cat", reporter, { kind: "input", blockId: "move", inputName: "STEPS" })).toBe(false);
    expect(serialize(manifest)).toBe(before);
  });
});

describe("moving a block chain to another sprite", () => {
  function project() {
    const manifest = fixture();
    const [stage, cat] = manifest.targets as (FixtureTarget & Record<string, unknown>)[];
    const dog = { name: "Dog", blocks: { greet: { opcode: "looks_show", topLevel: true, parent: null, x: 24, y: 24 } }, comments: {} };
    manifest.targets = [stage, cat, dog];
    return { manifest, stage, cat, dog };
  }

  it("moves a C-block with both mouths, reporter, obscured shadow and comment, preserving other edits through reopen", () => {
    const { manifest, cat, dog } = project();
    cat.blocks.turn.inputs.DEGREES = [1, [4, "91"]];
    cat.blocks.ifelse.inputs.CONDITION = [3, "lt", "fallback"];
    cat.blocks.fallback = { opcode: "operator_equals", parent: "ifelse", next: null, shadow: true, fields: {}, inputs: {} };
    cat.blocks.ifelse.comment = "linked";
    cat.comments = { linked: { blockId: "ifelse", text: "Check both branches" }, free: { blockId: null, text: "Stay here" } };
    expect(moveBlockChainToSprite(manifest, "Cat", "ifelse", "Dog")).toBeNull();
    const reopened = JSON.parse(serialize(manifest));
    expect(blocksOf(reopened)).toMatchObject({ turn: { inputs: { DEGREES: [1, [4, "91"]] } } });
    for (const id of ["ifelse", "show", "hide", "lt", "fallback"]) expect(blocksOf(reopened)[id]).toBeUndefined();
    const destination = blocksOf(reopened, "Dog");
    expect(destination.greet).toEqual(dog.blocks.greet);
    expect(destination.ifelse).toMatchObject({ parent: null, topLevel: true, inputs: { CONDITION: [3, "lt", "fallback"], SUBSTACK: [2, "show"], SUBSTACK2: [2, "hide"] }, comment: "linked" });
    for (const id of ["show", "hide", "lt", "fallback"]) expect(destination[id].parent).toBe("ifelse");
    expect(reopened.targets[1].comments).toEqual({ free: { blockId: null, text: "Stay here" } });
    expect(reopened.targets[2].comments).toEqual({ linked: { blockId: "ifelse", text: "Check both branches" } });
  });

  it("detaches a suffix and restores a value shadow when its reporter is transferred separately", () => {
    const { manifest, cat } = project();
    const reporter = insertReporterIntoInput(manifest, "Cat", "turn", "DEGREES", { opcode: "operator_add" })!;
    expect(moveBlockChainToSprite(manifest, "Cat", reporter, "Dog")).toBeNull();
    expect(cat.blocks.turn.inputs.DEGREES).toEqual([1, [4, "15"]]);
    expect(moveBlockChainToSprite(manifest, "Cat", "move", "Dog")).toBeNull();
    expect(cat.blocks.hat.next).toBeNull();
    expect(blocksOf(manifest, "Dog")).toMatchObject({
      move: { parent: null, topLevel: true, next: "turn" },
      turn: { parent: "move" },
      [reporter]: { parent: null, topLevel: true },
    });
  });

  it("preserves shared data references and refuses local or shadowed data without changing either sprite", () => {
    const { manifest, stage, cat, dog } = project();
    stage.variables = { score: ["Score", 1] };
    cat.lists = { local: ["Items", []] };
    cat.blocks.move.inputs.STEPS = [1, [12, "Score", "score"]];
    cat.blocks.turn.inputs.DEGREES = [1, [13, "Items", "local"]];
    const before = serialize(manifest);
    expect(moveBlockChainToSprite(manifest, "Cat", "move", "Dog")).toContain("Items");
    expect(serialize(manifest)).toBe(before);
    cat.blocks.turn.inputs.DEGREES = [1, [4, "15"]];
    Object.assign(dog, { variables: { other: ["Score", 2] } });
    const shadowed = serialize(manifest);
    expect(moveBlockChainToSprite(manifest, "Cat", "move", "Dog")).toContain("Score");
    expect(serialize(manifest)).toBe(shadowed);
    Object.assign(dog, { variables: {} });
    expect(moveBlockChainToSprite(manifest, "Cat", "move", "Dog")).toBeNull();
    expect(blocksOf(manifest, "Dog").move.inputs.STEPS).toEqual([1, [12, "Score", "score"]]);
  });

  it("preserves the project when the destination already owns an ID or the chain depends on a custom block", () => {
    const { manifest, cat, dog } = project();
    Object.assign(dog.blocks, { turn: dog.blocks.greet });
    const collision = serialize(manifest);
    expect(moveBlockChainToSprite(manifest, "Cat", "hat", "Dog")).toContain("same ID");
    expect(serialize(manifest)).toBe(collision);
    cat.blocks.show.opcode = "procedures_call";
    const custom = serialize(manifest);
    expect(moveBlockChainToSprite(manifest, "Cat", "ifelse", "Dog")).toContain("Custom blocks");
    expect(moveBlockChainToSprite(manifest, "Cat", "hat", "Stage")).toContain("another sprite");
    expect(moveBlockChainToSprite(manifest, "Cat", "hat", "Cat")).toContain("another sprite");
    expect(serialize(manifest)).toBe(custom);
  });
});

describe("insertTopLevel", () => {
  it("makes a head of its own at the drop position", () => {
    const manifest = fixture();
    const id = insertTopLevel(manifest, "Cat", { opcode: "event_whenkeypressed" }, 120, 300)!;
    const block = blocksOf(manifest)[id];
    expect(block.parent).toBeNull();
    expect(block.topLevel).toBe(true);
    expect(block.x).toBe(120);
    expect(block.y).toBe(300);
  });
});

describe("insertIntoMouth", () => {
  it("puts the new block at the mouth's head with the old head beneath it", () => {
    const manifest = fixture();
    const id = insertIntoMouth(manifest, "Cat", "ifelse", "SUBSTACK", { opcode: "looks_say" })!;
    const blocks = blocksOf(manifest);
    expect(blocks.ifelse.inputs.SUBSTACK).toEqual([2, id]);
    expect(blocks[id].parent).toBe("ifelse");
    expect(blocks[id].next).toBe("show");
    expect(blocks.show.parent).toBe(id);
  });

  it("fills an empty mouth", () => {
    const manifest = fixture();
    delete blocksOf(manifest).ifelse.inputs.SUBSTACK2;
    const id = insertIntoMouth(manifest, "Cat", "ifelse", "SUBSTACK2", { opcode: "looks_say" })!;
    expect(blocksOf(manifest).ifelse.inputs.SUBSTACK2).toEqual([2, id]);
    expect(blocksOf(manifest)[id].next).toBeNull();
  });
});

describe("deleteBlock", () => {
  it("rejoins the halves when the block sat between two", () => {
    const manifest = fixture();
    deleteBlock(manifest, "Cat", "move");
    const blocks = blocksOf(manifest);
    expect(blocks.hat.next).toBe("turn");
    expect(blocks.turn.parent).toBe("hat");
    expect(blocks.move).toBeUndefined();
  });

  it("promotes the rest of the stack when the head is deleted", () => {
    const manifest = fixture();
    deleteBlock(manifest, "Cat", "hat");
    const blocks = blocksOf(manifest);
    expect(blocks.move.parent).toBeNull();
    expect(blocks.move.topLevel).toBe(true);
    expect(blocks.move.x).toBe(24);
    expect(blocks.move.y).toBe(24);
    expect(blocks.hat).toBeUndefined();
  });

  it("hands the mouth to the block beneath, when there is one", () => {
    const manifest = fixture();
    // a mouth head with a sibling below it: show → say
    const say = appendBlock(manifest, "Cat", "show", { opcode: "looks_say" })!;
    deleteBlock(manifest, "Cat", "show");
    const blocks = blocksOf(manifest);
    expect(blocks.ifelse.inputs.SUBSTACK).toEqual([2, say]);
    expect(blocks[say].parent).toBe("ifelse");
    expect(blocks.show).toBeUndefined();
  });

  it("empties the mouth when nothing was beneath", () => {
    const manifest = fixture();
    deleteBlock(manifest, "Cat", "show");
    expect(blocksOf(manifest).ifelse.inputs.SUBSTACK).toBeUndefined();
  });

  it("takes what the block held with it", () => {
    const manifest = fixture();
    deleteBlock(manifest, "Cat", "ifelse");
    const blocks = blocksOf(manifest);
    expect(blocks.ifelse).toBeUndefined();
    expect(blocks.show).toBeUndefined();
    expect(blocks.hide).toBeUndefined();
    expect(blocks.lt).toBeUndefined();
  });
});

describe("setInputValue", () => {
  it("keeps a number a number", () => {
    const manifest = fixture();
    setInputValue(manifest, "Cat", "move", "STEPS", "42");
    expect(blocksOf(manifest).move.inputs.STEPS).toEqual([1, [4, "42"]]);
  });

  it("keeps a text input text", () => {
    const manifest = fixture();
    setInputValue(manifest, "Cat", "move", "STEPS", "hello");
    expect(blocksOf(manifest).move.inputs.STEPS).toEqual([1, [10, "hello"]]);
  });

  it("replaces a reporter the user typed over", () => {
    const manifest = fixture();
    const blocks = blocksOf(manifest);
    blocks.move.inputs.STEPS = [3, "lt", [4, "10"]];
    setInputValue(manifest, "Cat", "move", "STEPS", "7");
    expect(blocks.move.inputs.STEPS).toEqual([1, [4, "7"]]);
  });
});

describe("setField", () => {
  it("keeps the id a variable field carries beside its name", () => {
    const manifest = fixture();
    const blocks = blocksOf(manifest);
    blocks.turn.fields.DIRECTION = ["left-right", "menu-id"];
    setField(manifest, "Cat", "turn", "DIRECTION", "all around");
    expect(blocks.turn.fields.DIRECTION).toEqual(["all around", "menu-id"]);
  });
});

describe("serialize", () => {
  it("writes back everything the editor does not draw", () => {
    const manifest = fixture();
    appendBlock(manifest, "Cat", "turn", { opcode: "looks_say" });
    const written = JSON.parse(serialize(manifest)) as ScratchManifest;
    expect(written.meta).toEqual({ semver: "3.0.0" });
    expect(Object.keys(blocksOf(written))).toHaveLength(8);
  });
});

describe("renaming a custom block's parameter", () => {
  /** A definition, a call in the same sprite, a call in another, and a reporter reading it. */
  function custom(): ScratchManifest {
    return {
      targets: [
        { isStage: true, name: "Stage", blocks: {} },
        {
          isStage: false,
          name: "Cat",
          blocks: {
            define: {
              opcode: "procedures_definition",
              next: null,
              parent: null,
              topLevel: true,
              x: 0,
              y: 0,
              inputs: { custom_block: [1, "proto"] },
              fields: {},
            },
            proto: {
              opcode: "procedures_prototype",
              next: null,
              parent: null,
              shadow: true,
              inputs: {},
              fields: {},
              mutation: {
                proccode: "throw %s",
                argumentids: '["input0"]',
                argumentnames: '["power"]',
                argumentdefaults: '["10"]',
              },
            },
            call: {
              opcode: "procedures_call",
              next: null,
              parent: null,
              topLevel: true,
              x: 0,
              y: 200,
              inputs: { input0: [1, [4, "10"]] },
              fields: {},
              mutation: { proccode: "throw %s", argumentids: '["input0"]', argumentnames: '["power"]' },
            },
            reader: {
              opcode: "argument_reporter_string_number",
              next: null,
              parent: null,
              inputs: {},
              fields: { VALUE: ["power", null] },
            },
            other: {
              opcode: "procedures_call",
              next: null,
              parent: null,
              topLevel: true,
              x: 0,
              y: 400,
              inputs: {},
              fields: {},
              mutation: { proccode: "reset", argumentids: "[]", argumentnames: "[]" },
            },
          },
        },
        {
          isStage: false,
          name: "Dog",
          blocks: {
            elsewhere: {
              opcode: "procedures_call",
              next: null,
              parent: null,
              topLevel: true,
              x: 0,
              y: 0,
              inputs: { input0: [1, [4, "3"]] },
              fields: {},
              mutation: { proccode: "throw %s", argumentids: '["input0"]', argumentnames: '["power"]' },
            },
          },
        },
      ],
    };
  }

  it("renames the prototype, every call of that block, and the reporters that read it", () => {
    const manifest = custom();
    renameParameter(manifest, "throw %s", 0, "force");
    const [stage, cat, dog] = manifest.targets as { blocks: Record<string, ScratchBlockRecord> }[];
    expect(stage.blocks).toEqual({});
    expect(cat.blocks.proto.mutation?.argumentnames).toBe('["force"]');
    expect(cat.blocks.call.mutation?.argumentnames).toBe('["force"]');
    expect(dog.blocks.elsewhere.mutation?.argumentnames).toBe('["force"]');
    expect(cat.blocks.reader.fields.VALUE).toEqual(["force", null]);
  });

  it("leaves a different custom block, and its reporters, alone", () => {
    const manifest = custom();
    renameParameter(manifest, "throw %s", 0, "force");
    const cat = (manifest.targets as { blocks: Record<string, ScratchBlockRecord> }[])[1];
    expect(cat.blocks.other.mutation?.argumentnames).toBe("[]");
  });

  it("does nothing when the proccode names no block in the project", () => {
    const manifest = custom();
    renameParameter(manifest, "throw %s and %s", 0, "force");
    const cat = (manifest.targets as { blocks: Record<string, ScratchBlockRecord> }[])[1];
    expect(cat.blocks.proto.mutation?.argumentnames).toBe('["power"]');
    expect(cat.blocks.reader.fields.VALUE).toEqual(["power", null]);
  });
});

it("moves an imported standalone reporter and keeps its binding when attached", () => {
  const sprite = { name: "Cat", blocks: {
    loose: [12, "score", "score-id", 30, 40],
    say: { opcode: "looks_say", next: null, parent: null, inputs: { MESSAGE: [1, [10, "Hi"]] }, fields: {} },
  } };
  const manifest = { targets: [sprite] };
  expect(moveBlockChain(manifest, "Cat", "loose", { kind: "free", x: 55, y: 60 })).toBe(true);
  expect(sprite.blocks.loose).toEqual([12, "score", "score-id", 55, 60]);
  expect(moveBlockChain(manifest, "Cat", "loose", { kind: "input", blockId: "say", inputName: "MESSAGE" })).toBe(true);
  expect(sprite.blocks.say.inputs.MESSAGE).toEqual([3, "loose", [10, "Hi"]]);
  expect(sprite.blocks.loose).toMatchObject({ parent: "say", fields: { VARIABLE: ["score", "score-id"] } });
});
