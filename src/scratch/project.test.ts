import { describe, expect, it } from "vitest";

import { fieldText, inputValue, orderedTargets, proccodeOf, readProject, scriptsOf, stackFrom, substack } from "./project";

const manifest = {
  targets: [
    { isStage: true, name: "Stage", blocks: {}, currentCostume: 0, costumes: [{ name: "backdrop1" }] },
    {
      isStage: false,
      name: "Ball",
      currentCostume: 0,
      costumes: [{ name: "ball-a" }],
      blocks: {
        hat: { opcode: "event_whenflagclicked", next: "move", parent: null, topLevel: true, x: 40, y: 60, inputs: {}, fields: {} },
        move: { opcode: "motion_movesteps", next: null, parent: "hat", inputs: { STEPS: [1, [4, "10"]] }, fields: {} },
        loose: { opcode: "looks_show", next: null, parent: null, topLevel: true, x: 300, y: 20, inputs: {}, fields: {} },
        call: {
          opcode: "procedures_call",
          next: null,
          parent: null,
          topLevel: true,
          x: 10,
          y: 400,
          inputs: {},
          fields: {},
          mutation: { proccode: "throw %s" },
        },
        counter: {
          opcode: "data_setvariableto",
          next: null,
          parent: null,
          topLevel: true,
          x: 10,
          y: 500,
          inputs: { VALUE: [3, "reporter", [10, "0"]] },
          fields: { VARIABLE: ["score", "var-1"] },
        },
        reporter: { opcode: "operator_add", next: null, parent: "counter", inputs: {}, fields: {} },
        comment: null,
      },
    },
  ],
};

describe("reading a project manifest", () => {
  it("keeps the targets and the blocks it can read, and drops entries it cannot", () => {
    const project = readProject(manifest);
    expect(project.targets.map((target) => target.name)).toEqual(["Stage", "Ball"]);
    const ball = project.targets[1];
    expect(ball.blocks.move.opcode).toBe("motion_movesteps");
    expect(ball.blocks.comment).toBeUndefined();
    expect(ball.appearances.active?.name).toBe("ball-a");
  });

  it("uses the authored sprite and stage artwork even with missing entries before the active costume", () => {
    const { targets } = readProject({ targets: [
      { name: "Bird", currentCostume: 2, costumes: [{ name: "Rest", md5ext: "rest.png" }, null, { name: "Fly", assetId: "fly", dataFormat: "svg" }] },
      { name: "Stage", isStage: true, currentCostume: 9, costumes: [{ name: "Sky", md5ext: "sky.png" }] },
      { name: "Blank", costumes: [] },
    ] });
    expect(targets.map((target) => target.appearances.active?.memberName)).toEqual(["fly.svg", "sky.png", undefined]);
  });

  it("is not thrown by a file with no targets at all", () => {
    expect(readProject({}).targets).toEqual([]);
    expect(readProject("nonsense").targets).toEqual([]);
    expect(readProject(null).targets).toEqual([]);
  });

  it("puts the stage first, whatever order the file lists", () => {
    const project = readProject({ targets: [{ name: "Cat", blocks: {} }, { name: "Stage", isStage: true, blocks: {} }] });
    expect(orderedTargets(project).map((target) => target.name)).toEqual(["Stage", "Cat"]);
  });
});

describe("walking scripts", () => {
  const ball = readProject(manifest).targets[1];

  it("finds every top-level stack with the position the project placed it at", () => {
    expect(scriptsOf(ball).map((script) => script.id)).toEqual(["loose", "hat", "call", "counter"]);
    expect(scriptsOf(ball)[1]).toEqual({ id: "hat", x: 40, y: 60 });
  });

  it("follows `next` down a stack and stops rather than looping on a cycle", () => {
    expect(stackFrom(ball, "hat")).toEqual(["hat", "move"]);
    const looped = { ...ball, blocks: { ...ball.blocks, move: { ...ball.blocks.move, next: "hat" } } };
    expect(stackFrom(looped, "hat")).toEqual(["hat", "move"]);
  });
});

describe("reading a block's values", () => {
  const ball = readProject(manifest).targets[1];

  it("prefers the block plugged into a slot over the shadow it obscures", () => {
    expect(inputValue(ball, ball.blocks.counter.inputs.VALUE)).toEqual({ kind: "block", id: "reporter" });
  });

  it("reads a literal slot, and an empty one as empty", () => {
    expect(inputValue(ball, ball.blocks.move.inputs.STEPS)).toEqual({ kind: "text", text: "10" });
    expect(inputValue(ball, ball.blocks.move.inputs.MISSING)).toEqual({ kind: "empty" });
  });

  it("reads the stack a C-block's mouth holds, and names a custom call by its proccode", () => {
    const forever = {
      ...ball.blocks.move,
      opcode: "control_forever",
      inputs: { SUBSTACK: [2, "loose"] },
    };
    expect(substack(ball, forever, "SUBSTACK")).toBe("loose");
    expect(substack(ball, ball.blocks.move, "SUBSTACK")).toBeNull();
    expect(proccodeOf(ball.blocks.call)).toBe("throw %s");
  });

  it("shows a field's text, which is the value the user sees", () => {
    expect(fieldText(ball.blocks.counter, "VARIABLE")).toBe("score");
    expect(fieldText(ball.blocks.counter, "NONE")).toBe("");
  });
});
