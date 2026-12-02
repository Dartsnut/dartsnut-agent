import type { ScratchManifest } from "./edit";

export type ScratchDataKind = "variable" | "list";

export interface ScratchData {
  kind: ScratchDataKind;
  id: string;
  name: string;
  value: unknown;
  owner: string;
  isStage: boolean;
}

type RecordValue = Record<string, unknown>;

const DATA = {
  variable: { map: "variables", field: "VARIABLE", primitive: 12, opcode: "data_variable" },
  list: { map: "lists", field: "LIST", primitive: 13, opcode: "data_listcontents" },
} as const;
const kinds = ["variable", "list"] as const;

type DataTuple = [name: string, value: unknown, ...metadata: unknown[]];
const isDefinition = (value: unknown): value is DataTuple =>
  Array.isArray(value) && value.length >= 2 && typeof value[0] === "string";
const asObject = (value: unknown): RecordValue | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as RecordValue) : null;
const targetsOf = (manifest: ScratchManifest): RecordValue[] =>
  Array.isArray(manifest.targets) ? manifest.targets.map(asObject).filter((target) => target !== null) : [];
const dataMap = (target: RecordValue, kind: ScratchDataKind) => asObject(target[DATA[kind].map]);
const ownerOf = (targets: RecordValue[], data: ScratchData) =>
  targets.find((target) => target.name === data.owner && (target.isStage === true) === data.isStage);

export function scratchDataOf(rawTarget: unknown): ScratchData[] {
  const target = asObject(rawTarget);
  if (!target || typeof target.name !== "string") return [];
  const owner = target.name;
  const isStage = target.isStage === true;
  return kinds.flatMap((kind) => Object.entries(dataMap(target, kind) ?? {}).flatMap(([id, value]) =>
    isDefinition(value) ? [{ kind, id, name: value[0], value: value[1], owner, isStage }] : [],
  ));
}

function nameTaken(targets: RecordValue[], owner: RecordValue, kind: ScratchDataKind, name: string, exceptId?: string): boolean {
  return targets.some((target) => {
    if (target !== owner && target.isStage !== true && owner.isStage !== true) return false;
    return Object.entries(dataMap(target, kind) ?? {}).some(([id, value]) =>
      (target !== owner || id !== exceptId) && isDefinition(value) && value[0] === name,
    );
  });
}

export function createData(manifest: ScratchManifest, owner: string, kind: ScratchDataKind, name: string): string | null {
  const targets = targetsOf(manifest);
  const target = targets.find((candidate) => candidate.name === owner);
  if (!target || !name.trim() || nameTaken(targets, target, kind, name)) return null;
  const key = DATA[kind].map;
  const existing = dataMap(target, kind);
  if (target[key] != null && !existing) return null;
  const map = existing ?? {};
  let id: string;
  do {
    id = `d${crypto.getRandomValues(new Uint32Array(4)).join("-")}`;
  } while (targets.some((candidate) => kinds.some((type) => Object.hasOwn(dataMap(candidate, type) ?? {}, id))));
  map[id] = [name, kind === "variable" ? 0 : []];
  target[key] = map;
  return id;
}

function someBlockDataReference(raw: unknown, kind: ScratchDataKind, matches: (tuple: unknown[], index: number) => boolean): boolean {
  const { field, primitive } = DATA[kind];
  const compact = (value: unknown): boolean => {
    while (Array.isArray(value) && value[0] === 1) value = value[1];
    return Array.isArray(value) && value.length >= 3 && value[0] === primitive && matches(value, 1);
  };
  const block = asObject(raw);
  if (!block) return compact(raw);
  const value = asObject(block.fields)?.[field];
  if (Array.isArray(value) && matches(value, 0)) return true;
  for (const input of Object.values(asObject(block.inputs) ?? {})) {
    if (!Array.isArray(input)) continue;
    if (compact(input[0] === primitive ? input : input[1]) || (input[0] === 3 && compact(input[2]))) return true;
  }
  return false;
}

/** Reject a move if the engine would resolve a reference to different data. */
export function transferDataError(manifest: ScratchManifest, source: RecordValue, destination: RecordValue, blocks: readonly unknown[]): string | null {
  const stage = targetsOf(manifest).find((target) => target.isStage === true);
  for (const kind of kinds) {
    const from = dataMap(source, kind);
    const to = dataMap(destination, kind);
    const shared = stage && dataMap(stage, kind);
    const lookup = (map: RecordValue | null | undefined, name: string, id: string) => {
      if (!map) return undefined;
      const entry = Object.hasOwn(map, id) ? map[id] : undefined;
      return isDefinition(entry) ? entry : Object.values(map).find((item) => isDefinition(item) && item[0] === name);
    };
    for (const block of blocks) {
      let error: string | null = null;
      someBlockDataReference(block, kind, (tuple, index) => {
        const name = tuple[index];
        if (typeof name !== "string") return false;
        const fieldId = tuple[index + 1];
        const id = typeof fieldId === "string" && fieldId ? fieldId : name;
        const global = lookup(shared, name, id);
        const original = lookup(from, name, id) ?? global;
        if (original && original === (lookup(to, name, id) ?? global)) return false;
        error = `The ${kind} “${name}” would not refer to the same data on ${destination.name}.`;
        return true;
      });
      if (error) return error;
    }
  }
  return null;
}

/** Visit the name and ID in each native field or compact reporter, counting each block once. */
function visitReferences(
  targets: RecordValue[],
  owner: RecordValue,
  data: ScratchData,
  name: string,
  visit?: (tuple: unknown[], nameIndex: number) => void,
): number {
  let count = 0;
  for (const target of targets) {
    if (target !== owner && !data.isStage) continue;
    const localShadowsName = target !== owner && Object.values(dataMap(target, data.kind) ?? {}).some((entry) =>
      isDefinition(entry) && entry[0] === name,
    );
    for (const raw of Object.values(asObject(target.blocks) ?? {})) {
      let found = false;
      someBlockDataReference(raw, data.kind, (tuple, nameIndex) => {
        if (typeof tuple[nameIndex] !== "string") return false;
        const id = tuple[nameIndex + 1];
        const matches = typeof id === "string" && id ? id === data.id : !localShadowsName && tuple[nameIndex] === name;
        if (!matches) return false;
        found = true;
        visit?.(tuple, nameIndex);
        return !visit;
      });
      if (found) count += 1;
    }
  }
  return count;
}

function monitorParams(raw: unknown, data: ScratchData): RecordValue | null {
  const monitor = asObject(raw);
  const { field, opcode } = DATA[data.kind];
  if (monitor?.opcode !== opcode && !(data.kind === "list" && monitor?.opcode === "data_list")) return null;
  const params = asObject(monitor?.params) ?? {};
  const tuple = params[field];
  return monitor?.id === data.id || (Array.isArray(tuple) && tuple[1] === data.id) ? params : null;
}

export function renameData(manifest: ScratchManifest, data: ScratchData, name: string): boolean {
  const targets = targetsOf(manifest);
  const owner = ownerOf(targets, data);
  const entry = owner && dataMap(owner, data.kind)?.[data.id];
  if (!owner || !isDefinition(entry) || !name.trim() || entry[0] === name || nameTaken(targets, owner, data.kind, name, data.id)) return false;
  visitReferences(targets, owner, data, entry[0], (tuple, index) => { tuple[index] = name; });
  entry[0] = name;
  const field = DATA[data.kind].field;
  if (Array.isArray(manifest.monitors)) {
    for (const raw of manifest.monitors) {
      const params = monitorParams(raw, data);
      const value = params?.[field];
      if (Array.isArray(value)) value[0] = name;
      else if (params && typeof value === "string") params[field] = name;
    }
  }
  return true;
}

export function deleteData(manifest: ScratchManifest, data: ScratchData): boolean {
  const targets = targetsOf(manifest);
  const owner = ownerOf(targets, data);
  const map = owner && dataMap(owner, data.kind);
  const entry = map?.[data.id];
  if (!owner || !map || !isDefinition(entry)) return false;
  visitReferences(targets, owner, data, entry[0], (tuple, index) => { tuple[index + 1] = data.id; });
  delete map[data.id];
  if (Array.isArray(manifest.monitors)) manifest.monitors = manifest.monitors.filter((raw) => !monitorParams(raw, data));
  return true;
}

export function dataReferences(manifest: ScratchManifest, data: ScratchData): number {
  const targets = targetsOf(manifest);
  const owner = ownerOf(targets, data);
  const entry = owner && dataMap(owner, data.kind)?.[data.id];
  return owner && isDefinition(entry) ? visitReferences(targets, owner, data, entry[0]) : 0;
}
