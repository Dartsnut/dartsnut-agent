/**
 * The slice of `project.json` the editor draws.
 *
 * Third-party files are untrusted input: every field is read defensively and a
 * shape the model does not recognise renders as nothing rather than throwing,
 * because an editor that crashes on a stray comment block is worse than one
 * that shows the rest of the project.
 */

import { scratchDataOf, type ScratchData } from "./data";
import type { ScratchRunTarget } from "./runTarget";

export type ScratchField = unknown[] | null;

/** `[inputType, blockIdOrPrimitive, maybeObscuredShadow]`, as scratch-vm writes it. */
export type ScratchInput = unknown[];

export interface ScratchMutation {
  proccode?: string;
  argumentids?: string;
  [key: string]: unknown;
}

export interface ScratchBlock {
  opcode: string;
  next: string | null;
  parent: string | null;
  inputs: Record<string, ScratchInput>;
  fields: Record<string, ScratchField>;
  shadow?: boolean;
  topLevel?: boolean;
  x?: number;
  y?: number;
  mutation?: ScratchMutation;
}

export interface ScratchCostume {
  name: string;
}

export interface ScratchTarget {
  name: string;
  isStage: boolean;
  blocks: Record<string, ScratchBlock>;
  data: ScratchData[] | null;
  currentCostume: number;
  costumes: ScratchCostume[];
}

export type ScratchProjectIdentity = { projectId: string; fileName: string };

export type ScratchJsonResult =
  | { ok: true; identity: ScratchProjectIdentity; projectJson: string; runTarget: ScratchRunTarget }
  | { ok: false; reason: string; message: string };

export interface ScratchProject {
  targets: ScratchTarget[];
}

/** An object to index into, or null. Every field is checked where it is used, not here. */
const asObject = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** Scratch stores variable and list reporters as primitives as well as block objects. */
export function compactReporter(value: unknown): ScratchBlock | null {
  if (!Array.isArray(value) || value.length < 3 || typeof value[1] !== "string" || (value[0] !== 12 && value[0] !== 13)) return null;
  const variable = value[0] === 12;
  return {
    opcode: variable ? "data_variable" : "data_listcontents",
    parent: null,
    next: null,
    fields: { [variable ? "VARIABLE" : "LIST"]: value.slice(1, 3) },
    inputs: {},
  };
}

function readBlock(id: string, value: unknown): [string, ScratchBlock] | null {
  const reporter = compactReporter(value);
  if (reporter && Array.isArray(value)) {
    reporter.topLevel = true;
    if (typeof value[3] === "number") reporter.x = value[3];
    if (typeof value[4] === "number") reporter.y = value[4];
    return [id, reporter];
  }
  const block = asObject(value);
  if (!block || typeof block.opcode !== "string") return null;
  const inputs = asObject(block.inputs) ? (block.inputs as Record<string, ScratchInput>) : {};
  const fields = asObject(block.fields) ? (block.fields as Record<string, ScratchField>) : {};
  return [
    id,
    {
      opcode: block.opcode,
      next: typeof block.next === "string" ? block.next : null,
      parent: typeof block.parent === "string" ? block.parent : null,
      inputs,
      fields,
      shadow: block.shadow === true,
      topLevel: block.topLevel === true,
      x: typeof block.x === "number" ? block.x : undefined,
      y: typeof block.y === "number" ? block.y : undefined,
      mutation: asObject(block.mutation) ? (block.mutation as ScratchMutation) : undefined,
    },
  ];
}

function readTarget(value: unknown): ScratchTarget | null {
  const target = asObject(value);
  if (!target || typeof target.name !== "string") return null;
  const blocks: Record<string, ScratchBlock> = {};
  const rawBlocks = asObject(target.blocks);
  if (rawBlocks) {
    for (const [id, block] of Object.entries(rawBlocks)) {
      const read = readBlock(id, block);
      if (read) blocks[read[0]] = read[1];
    }
  }
  const costumes: ScratchCostume[] = Array.isArray(target.costumes)
    ? target.costumes.flatMap((costume) => {
        const read = asObject(costume);
        return read && typeof read.name === "string" ? [{ name: read.name }] : [];
      })
    : [];
  return {
    name: target.name,
    isStage: target.isStage === true,
    blocks,
    data: scratchDataOf(target),
    currentCostume: typeof target.currentCostume === "number" ? target.currentCostume : 0,
    costumes,
  };
}

/** Reads a manifest into the editor model. A file with no targets is a project with no targets. */
export function readProject(value: unknown): ScratchProject {
  const project = asObject(value);
  if (!project || !Array.isArray(project.targets)) return { targets: [] };
  const targets = project.targets.map(readTarget).filter((target): target is ScratchTarget => target !== null);
  const globals = targets.find((target) => target.isStage)?.data ?? [];
  for (const target of targets) {
    if (!target.isStage) target.data = [...globals, ...(target.data ?? [])];
  }
  return { targets };
}

/** The stage first, then sprites in file order — the order the sprite list uses. */
export function orderedTargets(project: ScratchProject): ScratchTarget[] {
  return [...project.targets].sort((left, right) => Number(right.isStage) - Number(left.isStage));
}

export interface ScriptOrigin {
  id: string;
  x: number;
  y: number;
}

/** Every stack a sprite holds, with the position the project places it at. */
export function scriptsOf(target: ScratchTarget): ScriptOrigin[] {
  return Object.entries(target.blocks)
    .filter(([, block]) => block.topLevel === true && block.parent === null)
    .map(([id, block]) => ({ id, x: block.x ?? 24, y: block.y ?? 24 }))
    .sort((left, right) => left.y - right.y || left.x - right.x);
}

/** The ids of a stack, head first. Stops on a cycle rather than spinning. */
export function stackFrom(target: ScratchTarget, headId: string): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  let cursor: string | null = headId;
  while (cursor && !seen.has(cursor)) {
    const block: ScratchBlock | undefined = target.blocks[cursor];
    if (!block) break;
    seen.add(cursor);
    ids.push(cursor);
    cursor = block.next;
  }
  return ids;
}

export type InlineValue =
  | { kind: "block"; id: string }
  | { kind: "reporter"; block: ScratchBlock }
  | { kind: "text"; text: string }
  | { kind: "empty" };

const primitiveText = (value: unknown): string => {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
};

/** The shadow revealed when the authored block is lifted out of a slot. */
export function uncoveredShadow(input: ScratchInput | undefined): ScratchInput | undefined {
  const shadow = input?.[0] === 3 ? input[2] : null;
  if (shadow == null) return undefined;
  // Older editor saves wrapped the primitive in an extra [1, ...] tuple.
  return Array.isArray(shadow) && shadow[0] === 1 ? shadow : [1, shadow];
}

/**
 * What sits in a value input: a block, a literal, or nothing.
 *
 * A shadow primitive is `[4, "10"]`-shaped; a reporter plugged into the
 * slot is `[3, "blockId", [4, …]]`, so the block wins and the shadow is what it
 * obscures. Either may be missing.
 */
export function inputValue(target: ScratchTarget, input: ScratchInput | undefined): InlineValue {
  if (!Array.isArray(input)) return { kind: "empty" };
  const primary = input[1];
  const reporter = compactReporter(input) ?? compactReporter(primary);
  if (reporter) return { kind: "reporter", block: reporter };
  if (typeof primary === "string") {
    return target.blocks[primary] ? { kind: "block", id: primary } : { kind: "empty" };
  }
  if (Array.isArray(primary)) {
    const text = primitiveText(primary[1]);
    return text ? { kind: "text", text } : { kind: "empty" };
  }
  return { kind: "empty" };
}

/** The stack inside a C-block's mouth, if the mouth holds one. */
export function substack(target: ScratchTarget, block: ScratchBlock, name: string): string | null {
  const input = block.inputs[name];
  if (!Array.isArray(input)) return null;
  const primary = input[1];
  return typeof primary === "string" && target.blocks[primary] ? primary : null;
}

/** A field's displayed text: `fields.NAME` is `[value]` or `[value, id]`. */
export function fieldText(block: ScratchBlock, name: string): string {
  const field = block.fields[name];
  return Array.isArray(field) ? primitiveText(field[0]) : "";
}

/** A custom block call's label is its proccode, not a message. */
export function proccodeOf(block: ScratchBlock): string {
  return typeof block.mutation?.proccode === "string" ? block.mutation.proccode : "";
}
