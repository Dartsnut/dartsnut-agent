/**
 * Edits to a project manifest, in the manifest's own shapes.
 *
 * The editor draws through `project.ts`, which reads a slice of the file and
 * drops everything the canvas has no use for. Edits go the other way: they
 * change the manifest itself, so a block the canvas marks as a noop, a variable,
 * a comment and a costume's asset id all survive being opened and saved
 * (ADR-0006). The view is re-derived from the edited manifest; nothing is
 * rebuilt from the view model.
 *
 * Every operation mutates the manifest it is handed and returns the id it made,
 * because the manifest the editor holds is a working copy — the file is only
 * touched by an explicit save.
 */

import type { ScratchField, ScratchInput, ScratchMutation } from "./project";

/** A parsed `project.json`. Values are checked where they are used, as in `project.ts`. */
export type ScratchManifest = Record<string, unknown>;

export interface NewBlock {
  opcode: string;
  fields?: Record<string, ScratchField>;
  inputs?: Record<string, ScratchInput>;
  mutation?: ScratchMutation;
}

const asObject = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** The named target's `blocks` map, or null when the manifest holds no such sprite. */
function blocksOf(manifest: ScratchManifest, target: string): Record<string, ScratchBlockRecord> | null {
  const targets = Array.isArray(manifest.targets) ? manifest.targets : [];
  for (const candidate of targets) {
    const record = asObject(candidate);
    if (record?.name !== target) continue;
    const blocks = asObject(record.blocks);
    if (!blocks) return null;
    return blocks as Record<string, ScratchBlockRecord>;
  }
  return null;
}

/** A block as the manifest holds it: what an edit writes back. */
export interface ScratchBlockRecord {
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
  [key: string]: unknown;
}

/** How a block hangs off the manifest: a stack head, a `next`, or a statement input. */
type Attachment =
  | { kind: "head" }
  | { kind: "next"; parentId: string }
  | { kind: "input"; parentId: string; inputName: string };

function attachmentOf(blocks: Record<string, ScratchBlockRecord>, id: string): Attachment {
  const block = blocks[id];
  const parentId = block.parent;
  if (!parentId || !blocks[parentId]) return { kind: "head" };
  const parent = blocks[parentId];
  if (parent.next === id) return { kind: "next", parentId };
  for (const [inputName, input] of Object.entries(parent.inputs ?? {})) {
    if (Array.isArray(input) && input[1] === id) return { kind: "input", parentId, inputName };
  }
  // A parent that points at neither is a file the editor did not write; treating
  // the block as a head is the reading that loses the least.
  return { kind: "head" };
}

/** The id a statement input holds, when it holds a stack rather than a literal. */
function statementHead(input: ScratchInput | undefined): string | null {
  const primary = Array.isArray(input) ? input[1] : null;
  return typeof primary === "string" ? primary : null;
}

/** Ids a block owns: the reporters and stacks plugged into its inputs. */
function ownedIds(blocks: Record<string, ScratchBlockRecord>, block: ScratchBlockRecord): string[] {
  const owned: string[] = [];
  const walk = (value: unknown) => {
    if (typeof value === "string") {
      if (blocks[value]) owned.push(value);
      return;
    }
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") Object.values(value).forEach(walk);
  };
  walk(block.inputs ?? {});
  return owned;
}

function freshId(blocks: Record<string, unknown>): string {
  let id: string;
  do {
    id = `b${Math.random().toString(36).slice(2, 10)}`;
  } while (id in blocks);
  return id;
}

function make(blocks: Record<string, ScratchBlockRecord>, spec: NewBlock, placement: Partial<ScratchBlockRecord>): string {
  const id = freshId(blocks);
  blocks[id] = {
    opcode: spec.opcode,
    inputs: spec.inputs ?? {},
    fields: spec.fields ?? {},
    next: null,
    parent: null,
    ...(spec.mutation ? { mutation: spec.mutation } : {}),
    ...placement,
  };
  return id;
}

/** Drop `id`, the stack beneath it, and everything hanging off any of their inputs. */
function discard(blocks: Record<string, ScratchBlockRecord>, id: string): void {
  const chain: string[] = [];
  let cursor: string | null = id;
  while (cursor && blocks[cursor] && !chain.includes(cursor)) {
    chain.push(cursor);
    cursor = blocks[cursor].next;
  }
  for (const each of chain) {
    const owned = ownedIds(blocks, blocks[each]);
    delete blocks[each];
    owned.forEach((ownedId) => discard(blocks, ownedId));
  }
}

/**
 * Put `spec` directly beneath `afterId`, taking over the block that followed it.
 *
 * This is also the insert-between case: dropping between two blocks is an append
 * beneath the upper one.
 */
export function appendBlock(manifest: ScratchManifest, target: string, afterId: string, spec: NewBlock): string | null {
  const blocks = blocksOf(manifest, target);
  const after = blocks?.[afterId];
  if (!blocks || !after) return null;
  const id = make(blocks, spec, { parent: afterId, next: after.next ?? null });
  if (after.next && blocks[after.next]) blocks[after.next].parent = id;
  after.next = id;
  return id;
}

/** Put `spec` at the top of a sprite's scripts, at the position it was dropped. */
export function insertTopLevel(manifest: ScratchManifest, target: string, spec: NewBlock, x: number, y: number): string | null {
  const blocks = blocksOf(manifest, target);
  if (!blocks) return null;
  return make(blocks, spec, { parent: null, next: null, topLevel: true, x, y });
}

/** Move an existing top-level script without changing its block structure. */
export function moveTopLevel(manifest: ScratchManifest, target: string, blockId: string, x: number, y: number): boolean {
  const block = blocksOf(manifest, target)?.[blockId];
  if (!block || !block.topLevel || block.parent !== null) return false;
  block.x = x;
  block.y = y;
  return true;
}

/**
 * Put `spec` at the head of a statement input's stack — the mouth of a C-block.
 *
 * A mouth holds its blocks the way a stack does, so the new block becomes the
 * head and the stack that was there hangs beneath it.
 */
export function insertIntoMouth(
  manifest: ScratchManifest,
  target: string,
  blockId: string,
  inputName: string,
  spec: NewBlock,
): string | null {
  const blocks = blocksOf(manifest, target);
  const holder = blocks?.[blockId];
  if (!blocks || !holder) return null;
  const existing = statementHead(holder.inputs?.[inputName]);
  const id = make(blocks, spec, { parent: blockId, next: existing });
  if (existing && blocks[existing]) blocks[existing].parent = id;
  holder.inputs = { ...(holder.inputs ?? {}), [inputName]: [2, id] };
  return id;
}
/** Put a new reporter in a value input, retaining its literal shadow if present. */
export function insertReporterIntoInput(
  manifest: ScratchManifest,
  target: string,
  blockId: string,
  inputName: string,
  spec: NewBlock,
): string | null {
  const blocks = blocksOf(manifest, target);
  const holder = blocks?.[blockId];
  if (!blocks || !holder) return null;
  const input = holder.inputs?.[inputName];
  const oldId = Array.isArray(input) && input[0] === 3 && typeof input[1] === "string" ? input[1] : null;
  const shadow = Array.isArray(input) && input[0] === 3 ? input[2] : input;
  if (oldId && blocks[oldId]) discard(blocks, oldId);
  const id = make(blocks, spec, { parent: blockId });
  holder.inputs = {
    ...(holder.inputs ?? {}),
    [inputName]: shadow === undefined ? [3, id] : [3, id, shadow],
  };
  return id;
}


/**
 * Remove a block, and hand its place to the block beneath it.
 *
 * Deleting from the middle of a stack rejoins the two halves; deleting a stack
 * head promotes the rest of the stack to a head of its own, because a head has
 * nothing above it to rejoin to. Whatever was inside the block goes with it —
 * a mouth's contents are part of the block, the way a Scratch user expects.
 */
export function deleteBlock(manifest: ScratchManifest, target: string, blockId: string): void {
  const blocks = blocksOf(manifest, target);
  const block = blocks?.[blockId];
  if (!blocks || !block) return;
  const nextId = block.next;
  const next = nextId ? blocks[nextId] : null;
  const where = attachmentOf(blocks, blockId);
  if (where.kind === "next") {
    const parent = blocks[where.parentId];
    parent.next = nextId ?? null;
    if (next) next.parent = where.parentId;
  } else if (where.kind === "input") {
    const parent = blocks[where.parentId];
    if (next) {
      next.parent = where.parentId;
      parent.inputs = { ...(parent.inputs ?? {}), [where.inputName]: [2, nextId] };
    } else {
      delete parent.inputs[where.inputName];
    }
  } else if (next) {
    next.parent = null;
    next.topLevel = true;
    next.x = block.x ?? 24;
    next.y = block.y ?? 24;
  }
  // The block's own chain is cut before it is discarded, or `discard` would walk
  // through the block that just took its place.
  block.next = null;
  discard(blocks, blockId);
}

export type ExistingDestination =
  | { kind: "topLevel"; x: number; y: number }
  | { kind: "after"; blockId: string }
  | { kind: "mouth"; blockId: string; inputName: string }
  | { kind: "input"; blockId: string; inputName: string };

function chainEnd(blocks: Record<string, ScratchBlockRecord>, headId: string): string | null {
  const seen = new Set<string>();
  let cursor = headId;
  while (blocks[cursor]?.next && !seen.has(cursor)) {
    seen.add(cursor);
    cursor = blocks[cursor].next as string;
  }
  return blocks[cursor] ? cursor : null;
}

/** Detach an existing block and its `next` suffix without deleting any records. */
export function detachBlock(manifest: ScratchManifest, target: string, blockId: string): boolean {
  const blocks = blocksOf(manifest, target);
  const block = blocks?.[blockId];
  if (!blocks || !block || block.shadow) return false;
  const where = attachmentOf(blocks, blockId);
  if (where.kind === "next") {
    const parent = blocks[where.parentId];
    if (parent.next !== blockId) return false;
    parent.next = block.next && blocks[block.next] ? block.next : null;
    if (parent.next) blocks[parent.next].parent = where.parentId;
  } else if (where.kind === "input") {
    const parent = blocks[where.parentId];
    const input = parent.inputs?.[where.inputName];
    if (!Array.isArray(input) || input[1] !== blockId) return false;
    const next = block.next && blocks[block.next] ? block.next : null;
    if (input[0] === 3 && input[2] !== undefined) {
      parent.inputs = { ...(parent.inputs ?? {}), [where.inputName]: [1, input[2]] };
    } else if (next) {
      parent.inputs = { ...(parent.inputs ?? {}), [where.inputName]: [2, next] };
      blocks[next].parent = where.parentId;
    } else {
      const copy = { ...(parent.inputs ?? {}) };
      delete copy[where.inputName];
      parent.inputs = copy;
    }
  }
  block.parent = null;
  block.topLevel = true;
  block.x = block.x ?? 24;
  block.y = block.y ?? 24;
  return true;
}

/** Attach an existing block chain without allocating or discarding records. */
export function attachExistingBlock(
  manifest: ScratchManifest,
  target: string,
  blockId: string,
  destination: ExistingDestination,
): boolean {
  const blocks = blocksOf(manifest, target);
  const head = blocks?.[blockId];
  if (!blocks || !head || !head.topLevel || head.parent !== null) return false;
  const tailId = chainEnd(blocks, blockId);
  if (!tailId) return false;
  if (destination.kind === "topLevel") {
    head.x = destination.x;
    head.y = destination.y;
    return true;
  }
  if (destination.kind === "after") {
    const owner = blocks[destination.blockId];
    if (!owner || owner === head || destination.blockId === tailId) return false;
    const existing = owner.next;
    owner.next = blockId;
    head.parent = destination.blockId;
    head.topLevel = false;
    delete head.x;
    delete head.y;
    blocks[tailId].next = existing ?? null;
    if (existing && blocks[existing]) blocks[existing].parent = tailId;
    return true;
  }
  if (destination.kind === "input") {
    const owner = blocks[destination.blockId];
    if (!owner || owner === head || destination.blockId === tailId || head.next) return false;
    const input = owner.inputs?.[destination.inputName];
    if (Array.isArray(input) && typeof input[1] === "string" && blocks[input[1]]) return false;
    const shadow = Array.isArray(input) && input[0] === 1 ? input[1] : undefined;
    owner.inputs = { ...(owner.inputs ?? {}), [destination.inputName]: shadow === undefined ? [2, blockId] : [3, blockId, shadow] };
    head.parent = destination.blockId;
    head.topLevel = false;
    delete head.x;
    delete head.y;
    return true;
  }
  const owner = blocks[destination.blockId];
  if (!owner || owner === head || destination.blockId === tailId) return false;
  const existing = statementHead(owner.inputs?.[destination.inputName]);
  owner.inputs = { ...(owner.inputs ?? {}), [destination.inputName]: [2, blockId] };
  head.parent = destination.blockId;
  head.topLevel = false;
  delete head.x;
  delete head.y;
  if (existing && blocks[existing]) blocks[existing].parent = tailId;
  blocks[tailId].next = existing;
  return true;
}

/** Remove a dragged chain, unlike deleteBlock which reconnects its successor. */
export function deleteBlockChain(manifest: ScratchManifest, target: string, blockId: string): boolean {
  const blocks = blocksOf(manifest, target);
  const block = blocks?.[blockId];
  if (!blocks || !block) return false;
  const where = attachmentOf(blocks, blockId);
  if (where.kind === "next") blocks[where.parentId].next = null;
  if (where.kind === "input") {
    const inputs = { ...(blocks[where.parentId].inputs ?? {}) };
    delete inputs[where.inputName];
    blocks[where.parentId].inputs = inputs;
  }
  discard(blocks, blockId);
  return true;
}

/**
 * Set the text of a value input.
 *
 * A reporter plugged into the slot is replaced: the user typed over what they
 * were looking at, and leaving a hidden block to resurface later would be the
 * editor disagreeing with the screen. The literal keeps the slot's own type so a
 * number stays a number.
 */
export function setInputValue(manifest: ScratchManifest, target: string, blockId: string, inputName: string, text: string): void {
  const block = blocksOf(manifest, target)?.[blockId];
  if (!block) return;
  const input = block.inputs?.[inputName];
  const primary = Array.isArray(input) ? input[1] : null;
  const wasText = Array.isArray(primary) && primary[0] === 10;
  const type = wasText || (!/^-?\d+(\.\d+)?$/.test(text) && text.trim() !== "") ? 10 : 4;
  block.inputs = { ...(block.inputs ?? {}), [inputName]: [1, [type, text]] };
}

/** Set a dropdown's value, keeping the id a variable field carries beside it. */
export function setField(manifest: ScratchManifest, target: string, blockId: string, fieldName: string, value: string): void {
  const block = blocksOf(manifest, target)?.[blockId];
  if (!block) return;
  const existing = block.fields?.[fieldName];
  const id = Array.isArray(existing) && existing.length > 1 ? existing[1] : null;
  block.fields = { ...(block.fields ?? {}), [fieldName]: [value, id] };
}

/** Every target's blocks, since a custom block is callable from any sprite. */
function everyBlock(manifest: ScratchManifest): ScratchBlockRecord[] {
  const targets = Array.isArray(manifest.targets) ? manifest.targets : [];
  const found: ScratchBlockRecord[] = [];
  for (const candidate of targets) {
    const blocks = asObject(asObject(candidate)?.blocks);
    if (!blocks) continue;
    for (const block of Object.values(blocks)) {
      const record = asObject(block);
      if (record && typeof record.opcode === "string") found.push(record as unknown as ScratchBlockRecord);
    }
  }
  return found;
}

function namesOf(mutation: ScratchMutation | undefined): string[] {
  const value = mutation?.argumentnames;
  if (Array.isArray(value)) return value.map((entry) => String(entry));
  if (typeof value !== "string" || !value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map((entry) => String(entry)) : [];
  } catch {
    return [];
  }
}

/**
 * Rename a custom block's parameter, everywhere the file names it.
 *
 * A parameter's name is written in four places: the definition's prototype,
 * every call's copy of the mutation, and each `argument reporter` block that
 * reads it. Renaming one and not the others leaves a definition whose callers
 * still carry the old name — a script that reads the wrong argument and gives
 * no hint why. Calls match on the proccode, which is what makes them calls of
 * *this* block.
 */
export function renameParameter(manifest: ScratchManifest, proccode: string, index: number, name: string): void {
  const blocks = everyBlock(manifest);
  // Read the old name before anything is rewritten: the reporters are found by it.
  const previous = blocks
    .map((block) => (block.mutation?.proccode === proccode ? namesOf(block.mutation)[index] : undefined))
    .find((value) => value !== undefined);
  for (const block of blocks) {
    if (block.mutation?.proccode === proccode) {
      const names = namesOf(block.mutation);
      names[index] = name;
      block.mutation.argumentnames = JSON.stringify(names);
      continue;
    }
    const reporter = block.fields?.VALUE;
    if (!previous || !Array.isArray(reporter) || reporter[0] !== previous) continue;
    if (block.opcode !== "argument_reporter_string_number" && block.opcode !== "argument_reporter_boolean") continue;
    block.fields = { ...block.fields, VALUE: [name, reporter[1] ?? null] };
  }
}

/** The manifest as the file holds it. */
export function serialize(manifest: ScratchManifest): string {
  return JSON.stringify(manifest);
}
