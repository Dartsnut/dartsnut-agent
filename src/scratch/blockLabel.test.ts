import { describe, expect, it } from "vitest";

import { isStatementRow, labelLines, statementArgument } from "./blockLabel";
import { blockDefinition } from "./vocabulary";

function lines(opcode: string) {
  const definition = blockDefinition(opcode);
  if (!definition) throw new Error(`${opcode} is not in the vocabulary`);
  return labelLines(definition);
}

describe("splitting a block label", () => {
  it("interleaves text and arguments in the order the message names them", () => {
    expect(lines("motion_movesteps")).toEqual([
      [
        { kind: "text", text: "move" },
        { kind: "arg", arg: expect.objectContaining({ type: "input_value", name: "STEPS" }) },
        { kind: "text", text: "steps" },
      ],
    ]);
  });

  it("puts the mouth on its own row, taking the argument of that row rather than the one above", () => {
    const [conditionRow, mouthRow] = lines("control_if");
    // `if %1 then\n%1`: row 0 carries CONDITION, row 1 carries the SUBSTACK.
    expect(conditionRow.some((segment) => segment.kind === "arg" && segment.arg.name === "CONDITION")).toBe(true);
    expect(isStatementRow(conditionRow)).toBe(false);
    expect(statementArgument(mouthRow)?.name).toBe("SUBSTACK");
    expect(isStatementRow(mouthRow)).toBe(true);
  });

  it("draws a cap block's mouth on the row after its text", () => {
    const rows = lines("control_forever");
    expect(rows[0]).toEqual([{ kind: "text", text: "forever" }]);
    expect(statementArgument(rows[1])?.name).toBe("SUBSTACK");
  });

  it("keeps a dropdown's row free of stray whitespace segments", () => {
    const [row] = lines("looks_costumenumbername");
    expect(row.every((segment) => segment.kind === "arg" || segment.text.trim() !== "")).toBe(true);
  });
});
