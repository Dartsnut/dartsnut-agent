import type { BlockArgument, BlockDefinition } from "./vocabulary";

/**
 * A block's own lines, in the order scratch-blocks writes them.
 *
 * scratch-blocks writes a label as `message0`…`messageN`, one per row, with `%N`
 * marking where that row's Nth argument goes; `%1` in `message1` is `args1[0]`,
 * not `args0[0]`. A statement input takes the rest of the line it appears on and
 * then a row of its own, which is the mouth: `define %1` is a line of text with
 * a mouth under it, and `if/else` is a line, a mouth, a line, another mouth.
 */
export type Segment =
  | { kind: "text"; text: string }
  | { kind: "arg"; arg: BlockArgument };

export type BlockLine = { kind: "row"; segments: Segment[] } | { kind: "mouth"; arg: BlockArgument };

export function blockLayout(definition: BlockDefinition): BlockLine[] {
  const lines: BlockLine[] = [];
  // An empty message is still a row position, so slots are read off the label
  // rather than off the arguments' own numbering.
  definition.label.split("\n").forEach((message, slot) => {
    const args = definition.args.filter((arg) => arg.slot === slot);
    let row: Segment[] = [];
    const flush = () => {
      if (row.length) lines.push({ kind: "row", segments: row });
      row = [];
    };
    for (const part of message.split(/(%\d)/)) {
      if (!part) continue;
      const placeholder = /^%(\d)$/.exec(part);
      if (placeholder) {
        const arg = args[Number(placeholder[1]) - 1];
        if (arg) {
          if (arg.type === "input_statement") {
            flush();
            lines.push({ kind: "mouth", arg });
          } else if (!arg.icon) {
            // An icon is an image scratch-blocks draws in its media folder; the
            // editor has no copy of it yet, so the slot stays empty.
            row.push({ kind: "arg", arg });
          }
          continue;
        }
      }
      // The row is a flex line with its own gap, so surrounding spaces are noise.
      if (part.trim()) row.push({ kind: "text", text: part.trim() });
    }
    flush();
  });
  return lines;
}
