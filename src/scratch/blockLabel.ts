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
  | { kind: "arg"; arg: BlockArgument }
  /** A parameter's name, drawn on a definition's prototype (#42). */
  | { kind: "param"; name: string; index: number };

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

/** `%s`, `%n` and `%b` are the parameters a proccode can carry. */
const PARAMETER = /%([snb])/g;

/** `argumentids` and `argumentnames` are JSON strings in a `.sb3`, arrays in memory. */
function listOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((entry) => String(entry));
  if (typeof value !== "string" || !value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map((entry) => String(entry)) : [];
  } catch {
    return [];
  }
}

type Piece = { kind: "text"; text: string } | { kind: "slot"; boolean: boolean; index: number };

function pieces(proccode: string): Piece[] {
  const found: Piece[] = [];
  let index = 0;
  let from = 0;
  for (const match of proccode.matchAll(PARAMETER)) {
    const at = match.index ?? 0;
    const text = proccode.slice(from, at).trim();
    if (text) found.push({ kind: "text", text });
    found.push({ kind: "slot", boolean: match[1] === "b", index });
    index += 1;
    from = at + match[0].length;
  }
  const tail = proccode.slice(from).trim();
  if (tail) found.push({ kind: "text", text: tail });
  return found;
}

/**
 * A custom block call's own shape: `proccode` split on its parameters.
 *
 * scratch-blocks declares no shape for a call — it builds one at run time from
 * the block's mutation — so the label is the proccode and each `%s`/`%b` is an
 * input named by the argument id it stands in for. The ids are what tie a call
 * to its definition; the names are only for the definition to show.
 */
export function proccodeSegments(argumentids: unknown, proccode: string): Segment[] {
  const ids = listOf(argumentids);
  return pieces(proccode).map((piece) =>
    piece.kind === "text"
      ? piece
      : {
          kind: "arg" as const,
          arg: {
            // A proccode has one line, so every parameter sits in slot 0.
            slot: 0,
            type: piece.boolean ? ("input_boolean" as const) : ("input_value" as const),
            name: ids[piece.index] ?? "",
          },
        },
  );
}

/** The same shape for a definition, whose parameters are names rather than slots. */
export function proccodeParams(argumentnames: unknown, proccode: string): Segment[] {
  const names = listOf(argumentnames);
  return pieces(proccode).map((piece) =>
    piece.kind === "text"
      ? piece
      : { kind: "param" as const, name: names[piece.index] ?? "", index: piece.index },
  );
}
