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

import { blockDefinition } from "./vocabulary";
import { transferDataError } from "./data";
import { stringifyManifest } from "./manifestJson";
import { compactReporter, uncoveredShadow, type ScratchField, type ScratchInput, type ScratchMutation } from "./project";

/** A parsed `project.json`. Values are checked where they are used, as in `project.ts`. */
export type ScratchManifest = Record<string, unknown>;

export interface NewBlock {
  opcode: string;
  fields?: Record<string, ScratchField>;
  inputs?: Record<string, ScratchInput>;
  mutation?: ScratchMutation;
  shadows?: Record<string, { opcode: string; fields: Record<string, ScratchField> }>;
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
    if (Array.isArray(input) && input[0] !== 12 && input[0] !== 13 && input[1] === id) return { kind: "input", parentId, inputName };
  }
  // A parent that points at neither is a file the editor did not write; treating
  // the block as a head is the reading that loses the least.
  return { kind: "head" };
}

function detachBlock(blocks: Record<string, ScratchBlockRecord>, source: Attachment, sourceInput?: ScratchInput): void {
  if (source.kind === "next") blocks[source.parentId].next = null;
  if (source.kind === "input") {
    const inputs = blocks[source.parentId].inputs;
    const fallback = uncoveredShadow(sourceInput);
    if (fallback) inputs[source.inputName] = fallback;
    else delete inputs[source.inputName];
  }
}

/** The id a statement input holds, when it holds a stack rather than a literal. */
function statementHead(input: ScratchInput | undefined): string | null {
  const primary = Array.isArray(input) ? input[1] : null;
  return typeof primary === "string" ? primary : null;
}

/** Ids a block owns: the reporters and stacks plugged into its inputs. */
function ownedIds(blocks: Record<string, ScratchBlockRecord>, block: ScratchBlockRecord): string[] {
  const owned: string[] = [];
  for (const input of Object.values(block.inputs ?? {})) {
    if (!Array.isArray(input) || input[0] === 12 || input[0] === 13) continue;
    if (typeof input[1] === "string" && Object.hasOwn(blocks, input[1])) owned.push(input[1]);
    if (input[0] === 3 && typeof input[2] === "string" && Object.hasOwn(blocks, input[2])) owned.push(input[2]);
  }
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
    inputs: spec.shadows ? { ...spec.inputs } : spec.inputs ?? {},
    fields: spec.fields ?? {},
    next: null,
    parent: null,
    ...(spec.mutation ? { mutation: spec.mutation } : {}),
    ...placement,
  };
  if (spec.shadows) {
    for (const [name, shadow] of Object.entries(spec.shadows)) {
      blocks[id].inputs[name] = [1, make(blocks, shadow, { parent: id, shadow: true })];
    }
  }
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
  const oldId = (input?.[0] === 2 || input?.[0] === 3) && typeof input[1] === "string" ? input[1] : null;
  const savedShadow = input?.[0] === 1 ? input[1] : input?.[0] === 3 ? input[2] : null;
  const shadow = Array.isArray(savedShadow) && savedShadow[0] === 1 ? savedShadow[1] : savedShadow;
  if (oldId && blocks[oldId]) discard(blocks, oldId);
  const id = make(blocks, spec, { parent: blockId });
  holder.inputs = {
    ...(holder.inputs ?? {}),
    [inputName]: shadow == null ? [2, id] : [3, id, shadow],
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

type ExistingDestination =
  | { kind: "free"; x: number; y: number }
  | { kind: "delete" }
  | { kind: "after"; blockId: string }
  | { kind: "mouth" | "input"; blockId: string; inputName: string };

/** The picked-up suffix and everything owned by its blocks. */
export function carriedBlocks(manifest: ScratchManifest, target: string, blockId: string): Set<string> | null {
  const blocks = blocksOf(manifest, target);
  if (!blocks || !Object.hasOwn(blocks, blockId) || blocks[blockId].shadow) return null;
  if (compactReporter(blocks[blockId])) return new Set([blockId]);
  const carried = new Set<string>();
  const pending = [blockId];
  for (let index = 0; index < pending.length; index += 1) {
    const id = pending[index];
    if (carried.has(id) || !Object.hasOwn(blocks, id)) return null;
    carried.add(id);
    const block = blocks[id];
    for (const child of ownedIds(blocks, block)) {
      if (blocks[child].parent !== id) return null;
      pending.push(child);
    }
    if (block.next) {
      if (blocks[block.next]?.parent !== id) return null;
      pending.push(block.next);
    }
  }
  return carried;
}

/** Change only the boundary links of the carried suffix, after validating both ends. */
export function moveBlockChain(manifest: ScratchManifest, target: string, id: string, destination: ExistingDestination): boolean {
  const blocks = blocksOf(manifest, target);
  const carried = carriedBlocks(manifest, target, id);
  if (!blocks || !carried) return false;
  const rawHead = blocks[id];
  const compact = Array.isArray(rawHead) ? rawHead : null;
  const reporter = compactReporter(compact);
  const head: ScratchBlockRecord = reporter ? { ...reporter, topLevel: true } : rawHead;
  if (reporter && compact) {
    head.x = typeof compact[3] === "number" ? compact[3] : undefined;
    head.y = typeof compact[4] === "number" ? compact[4] : undefined;
  }
  const source = attachmentOf(blocks, id);
  if (source.kind === "head" && (head.parent != null || !head.topLevel)) return false;
  const sourceInput = source.kind === "input" ? blocks[source.parentId].inputs[source.inputName] : undefined;
  if (sourceInput?.[0] === 1) return false;

  let tailId = id;
  while (blocks[tailId].next) tailId = blocks[tailId].next!;
  let continuation: string | null = null;
  let shadow: unknown;
  if ("blockId" in destination) {
    const ownerId = destination.blockId;
    if (!Object.hasOwn(blocks, ownerId) || carried.has(ownerId)) return false;
    const owner = blocks[ownerId];
    const shape = blockDefinition(head.opcode)?.shape ?? "stack";
    if (destination.kind === "input") {
      // Returning to the source is a no-op because previewing the drag leaves it attached.
      if (source.kind === "input" && source.parentId === ownerId && source.inputName === destination.inputName) return false;
      if ((shape !== "reporter" && shape !== "boolean") || head.next) return false;
      const input = owner.inputs?.[destination.inputName];
      // Do not discard another authored reporter when moving an existing one.
      if (input && input[0] !== 1) return false;
      shadow = input?.[1];
    } else {
      if (shape !== "stack" && shape !== "cap") return false;
      if (destination.kind === "after" && blockDefinition(owner.opcode)?.shape === "cap") return false;
      continuation = destination.kind === "after" ? owner.next : statementHead(owner.inputs?.[destination.inputName]);
      if (continuation && (carried.has(continuation) || blocks[continuation]?.parent !== ownerId || blockDefinition(blocks[tailId].opcode)?.shape === "cap")) return false;
    }
  } else if (destination.kind === "free" && source.kind === "head" && (head.x ?? 24) === destination.x && (head.y ?? 24) === destination.y) {
    return false;
  }

  detachBlock(blocks, source, sourceInput);

  if (destination.kind === "delete") {
    for (const member of carried) delete blocks[member];
  } else if (destination.kind === "free" && compact) {
    compact[3] = destination.x;
    compact[4] = destination.y;
  } else if (destination.kind === "free") {
    Object.assign(head, { parent: null, topLevel: true, x: destination.x, y: destination.y });
  } else {
    if (compact) blocks[id] = head;
    const owner = blocks[destination.blockId];
    head.parent = destination.blockId;
    head.topLevel = false;
    delete head.x;
    delete head.y;
    if (destination.kind === "after") owner.next = id;
    else (owner.inputs ??= {})[destination.inputName] = shadow == null ? [2, id] : [3, id, shadow];
    blocks[tailId].next = continuation;
    if (continuation) blocks[continuation].parent = tailId;
  }
  return true;
}

/** Move records intact. Return a reason without mutating either sprite if the drop is unsafe. */
export function moveBlockChainToSprite(manifest: ScratchManifest, target: string, id: string, destination: string): string | null {
  const targets = Array.isArray(manifest.targets) ? manifest.targets.map(asObject) : [];
  const sourceTarget = targets.find((entry) => entry?.name === target);
  const destinationTarget = targets.find((entry) => entry?.name === destination);
  const blocks = blocksOf(manifest, target);
  const to = blocksOf(manifest, destination);
  const carried = carriedBlocks(manifest, target, id);
  if (!sourceTarget || !destinationTarget || destinationTarget.isStage === true || target === destination || !blocks || !to || !carried) {
    return "Choose another sprite to move these blocks.";
  }
  const head = blocks[id];
  const compact = Array.isArray(head) && compactReporter(head) ? head : null;
  const source = attachmentOf(blocks, id);
  const sourceInput = source.kind === "input" ? blocks[source.parentId].inputs[source.inputName] : undefined;
  if ((!compact && source.kind === "head" && (head.parent != null || !head.topLevel)) || sourceInput?.[0] === 1) {
    return "This block cannot be detached from its script.";
  }
  const members: ScratchBlockRecord[] = [];
  for (const member of carried) {
    if (member in to) return "That sprite already contains a block with the same ID.";
    members.push(blocks[member]);
  }
  // shortcut: custom blocks are sprite-local, support transfer once definitions and their callers can move together.
  if (members.some(({ opcode }) => typeof opcode === "string" && (opcode.startsWith("procedures_") || opcode.startsWith("argument_reporter_")))) {
    return "Custom blocks and their inputs belong to the sprite that defines them.";
  }
  const dataError = transferDataError(manifest, sourceTarget, destinationTarget, members);
  if (dataError) return dataError;

  const sourceComments = asObject(sourceTarget.comments);
  const commentIds = new Set(members.map((block) => block.comment).filter((value): value is string => typeof value === "string"));
  const comments = Object.entries(sourceComments ?? {}).filter(([commentId, comment]) => {
    const blockId = asObject(comment)?.blockId;
    return commentIds.has(commentId) || (typeof blockId === "string" && carried.has(blockId));
  });
  const destinationComments = asObject(destinationTarget.comments) ?? {};
  if (comments.some(([commentId]) => commentId in destinationComments)) return "That sprite already contains a comment with the same ID.";

  // Leave room to the right of existing script origins, using the canvas's horizontal allowance.
  let x = 24;
  for (const block of Object.values(to)) {
    if (block.topLevel || (Array.isArray(block) && compactReporter(block))) {
      const left = Array.isArray(block) ? block[3] : block.x;
      x = Math.max(x, (typeof left === "number" && Number.isFinite(left) ? left : 24) + 460);
    }
  }
  detachBlock(blocks, source, sourceInput);
  if (compact) {
    compact[3] = x;
    compact[4] = 24;
  } else {
    Object.assign(head, { parent: null, topLevel: true, x, y: 24 });
  }
  for (const member of carried) {
    to[member] = blocks[member];
    delete blocks[member];
  }
  if (sourceComments && comments.length > 0) {
    for (const [commentId, comment] of comments) {
      destinationComments[commentId] = comment;
      delete sourceComments[commentId];
    }
    destinationTarget.comments = destinationComments;
  }
  return null;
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

/** A data dropdown writes its selected name and id together. */
export function setField(manifest: ScratchManifest, target: string, blockId: string, fieldName: string, value: string, dataId?: string): void {
  const block = blocksOf(manifest, target)?.[blockId];
  if (!block) return;
  const existing = block.fields?.[fieldName];
  const id = dataId ?? (Array.isArray(existing) && existing.length > 1 ? existing[1] : null);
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
  return stringifyManifest(manifest);
}
