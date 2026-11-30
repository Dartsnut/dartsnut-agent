import type { BlockArgument, BlockDefinition } from "./vocabulary";

/**
 * Splitting a block's label into text and arguments.
 *
 * scratch-blocks writes a label as `message0`…`message3`, one per row, with `%N`
 * marking where the Nth argument of that row goes; `%1` in `message1` is
 * `args1[0]`, not `args0[0]`. A C-block therefore has its mouth on its second
 * row, which is exactly what the renderer needs to draw.
 */
export type Segment =
  | { kind: "text"; text: string }
  | { kind: "arg"; arg: BlockArgument };

export function labelLines(definition: BlockDefinition): Segment[][] {
  const bySlot = new Map<number, BlockArgument[]>();
  for (const arg of definition.args) {
    const slot = bySlot.get(arg.slot) ?? [];
    slot.push(arg);
    bySlot.set(arg.slot, slot);
  }

  const lines = definition.label.split("\n");
  return lines.map((line, index) => {
    const args = bySlot.get(index) ?? [];
    const segments: Segment[] = [];
    for (const part of line.split(/(%\d)/)) {
      if (!part) continue;
      const placeholder = /^%(\d)$/.exec(part);
      if (placeholder) {
        const arg = args[Number(placeholder[1]) - 1];
        if (arg) {
          segments.push({ kind: "arg", arg });
          continue;
        }
      }
      // The row is a flex line with its own gap, so surrounding spaces are noise.
      segments.push({ kind: "text", text: part.trim() });
    }
    return segments.filter((segment) => segment.kind !== "text" || segment.text.trim() !== "");
  });
}

/** Whether a row is the block's own line rather than a mouth. */
export function isStatementRow(segments: Segment[]): boolean {
  return segments.some((segment) => segment.kind === "arg" && segment.arg.type === "input_statement");
}

/** The argument a mouth is drawn for, or null when the row is a plain line. */
export function statementArgument(segments: Segment[]): BlockArgument | null {
  for (const segment of segments) {
    if (segment.kind === "arg" && segment.arg.type === "input_statement") return segment.arg;
  }
  return null;
}
