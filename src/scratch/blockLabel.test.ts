import { describe, expect, it } from "vitest";

import { blockLayout, type BlockLine } from "./blockLabel";
import { blockDefinition } from "./vocabulary";

function layout(opcode: string): BlockLine[] {
  const definition = blockDefinition(opcode);
  if (!definition) throw new Error(`${opcode} is not in the vocabulary`);
  return blockLayout(definition);
}

function rows(lines: BlockLine[]): BlockLine[] {
  return lines.filter((line) => line.kind === "row");
}

describe("laying out a block's label", () => {
  it("interleaves text and arguments in the order the message names them", () => {
    const [line] = layout("motion_movesteps");
    expect(line).toEqual({
      kind: "row",
      segments: [
        { kind: "text", text: "move" },
        { kind: "arg", arg: expect.objectContaining({ type: "input_value", name: "STEPS" }) },
        { kind: "text", text: "steps" },
      ],
    });
  });

  it("puts the mouth on its own line, taking the argument of that line rather than the one above", () => {
    const [condition, mouth] = layout("control_if");
    // `if %1 then\n%1`: line 0 carries CONDITION, line 1 carries the SUBSTACK.
    expect(condition.kind === "row" && condition.segments.some((segment) => segment.kind === "arg" && segment.arg.name === "CONDITION")).toBe(true);
    expect(mouth.kind === "mouth" && mouth.arg.name).toBe("SUBSTACK");
  });

  it("keeps both mouths of an if/else, with the else between them", () => {
    const lines = layout("control_if_else");
    const text = (line: BlockLine) =>
      line.kind === "mouth"
        ? line.arg.name
        : line.segments
            .map((segment) =>
              segment.kind === "text" ? segment.text : segment.kind === "param" ? segment.name : segment.arg.name,
            )
            .join(" ");
    expect(lines.map(text)).toEqual([
      "if CONDITION then",
      "SUBSTACK",
      "else",
      "SUBSTACK2",
    ]);
  });

  it("draws a cap block's mouth under its own line", () => {
    const lines = layout("control_forever");
    expect(lines).toHaveLength(2);
    expect(rows(lines)[0]).toEqual({ kind: "row", segments: [{ kind: "text", text: "forever" }] });
    expect(lines[1].kind === "mouth" && lines[1].arg.name).toBe("SUBSTACK");
  });

  it("keeps the text of a definition hat, whose mouth shares its message", () => {
    const lines = layout("procedures_definition");
    expect(rows(lines)[0]).toEqual({ kind: "row", segments: [{ kind: "text", text: "define" }] });
    expect(lines[1].kind === "mouth" && lines[1].arg.name).toBe("custom_block");
  });

  it("drops a row that only carried an icon, rather than drawing an empty bar", () => {
    // `repeat %1\n%1\n%1`: the third line is the loop arrow scratch-blocks
    // draws inside the mouth.
    expect(layout("control_repeat")).toHaveLength(2);
  });

  it("keeps a dropdown's row free of stray whitespace segments", () => {
    const [line] = layout("looks_costumenumbername");
    expect(
      line.kind === "row" && line.segments.every((segment) => segment.kind !== "text" || segment.text.trim() !== ""),
    ).toBe(true);
  });
});
