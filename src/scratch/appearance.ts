import { appearanceLookupKey, uniqueAssetName, type PreparedScratchAsset } from "./assetImport";
import type { ScratchManifest } from "./edit";

const recordOf = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

const ownedEntry = Symbol("owned appearance");

export type ScratchArtworkPlacement = {
  bitmapResolution: number;
  rotationCenterX: number | null;
  rotationCenterY: number | null;
};

export type ScratchAppearance = Readonly<ScratchArtworkPlacement & {
  [ownedEntry]: { owner: Record<string, unknown>; entry: Record<string, unknown> };
  index: number;
  name: string;
  memberName: string | null;
  authoredId?: string;
}>;

export function appearanceIdentity(appearance: ScratchAppearance): object {
  return appearance[ownedEntry].entry;
}

export type AppearanceChange =
  | { type: "activate" | "duplicate" | "delete" }
  | { type: "rename"; name: string }
  | { type: "copy"; targetName: string }
  | { type: "move"; by: -1 | 1 };

const finite = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;

function memberOf(entry: Record<string, unknown>): string | null {
  if (typeof entry.md5ext === "string" && entry.md5ext) return entry.md5ext;
  if (typeof entry.assetId !== "string" || !entry.assetId || typeof entry.dataFormat !== "string" || !entry.dataFormat) return null;
  return `${entry.assetId}.${entry.dataFormat}`;
}

export function findArtworkOwner(manifest: ScratchManifest, name: string) {
  if (!Array.isArray(manifest.targets)) return undefined;
  for (const raw of manifest.targets as unknown[]) {
    const target = recordOf(raw);
    if (target?.name === name) return target;
  }
  return undefined;
}

function entriesOf(owner: Record<string, unknown>): ScratchAppearance[] {
  if (!Array.isArray(owner.costumes)) return [];
  return (owner.costumes as unknown[]).flatMap((raw, index) => {
    const entry = recordOf(raw);
    if (!entry || typeof entry.name !== "string") return [];
    const resolution = finite(entry.bitmapResolution);
    return [{
      [ownedEntry]: { owner, entry },
      index,
      name: entry.name,
      memberName: memberOf(entry),
      authoredId: typeof entry.dartsnutCostumeId === "string" ? entry.dartsnutCostumeId : undefined,
      bitmapResolution: resolution !== null && resolution > 0 ? resolution : 1,
      rotationCenterX: finite(entry.rotationCenterX),
      rotationCenterY: finite(entry.rotationCenterY),
    }];
  });
}

export function readAppearances(manifest: ScratchManifest, targetName: string) {
  const owner = findArtworkOwner(manifest, targetName);
  const entries = owner ? entriesOf(owner) : [];
  return { entries, active: entries.find(({ index }) => index === owner?.currentCostume) ?? entries[0] };
}

function renameReferences(target: Record<string, unknown>, isBackdrop: boolean, previous: string, name: string) {
  const blocks = recordOf(target.blocks);
  if (!blocks) return;
  const field = isBackdrop ? "BACKDROP" : "COSTUME";
  const key = appearanceLookupKey(previous);
  const refersToPrevious = (value: unknown) => typeof value === "string" && appearanceLookupKey(value) === key;
  for (const rawBlock of Object.values(blocks)) {
    const block = recordOf(rawBlock);
    if (!block) continue;
    const opcode = block.opcode;
    if (isBackdrop ? opcode === "looks_backdrops" || opcode === "event_whenbackdropswitchesto" : opcode === "looks_costume") {
      const value = recordOf(block.fields)?.[field];
      if (Array.isArray(value) && refersToPrevious(value[0])) value[0] = name;
    }
    if (isBackdrop ? opcode === "looks_switchbackdropto" || opcode === "looks_switchbackdroptoandwait" : opcode === "looks_switchcostumeto") {
      const input = recordOf(block.inputs)?.[field];
      if (!Array.isArray(input)) continue;
      for (const literal of [input[1], input[2]]) {
        if (Array.isArray(literal) && literal[0] === 10 && refersToPrevious(literal[1])) literal[1] = name;
      }
    }
  }
}

/** Returns the name to browse after the edit, or false if nothing changed. */
export function changeAppearance(manifest: ScratchManifest, appearance: ScratchAppearance, change: AppearanceChange): string | false {
  const { owner, entry } = appearance[ownedEntry];
  if (!Array.isArray(manifest.targets) || !manifest.targets.includes(owner) || !Array.isArray(owner.costumes)) return false;
  const entries = entriesOf(owner);
  const position = entries.findIndex((candidate) => candidate[ownedEntry].entry === entry);
  if (position === -1) return false;
  const { index, name } = entries[position];
  const active = entries.find((candidate) => candidate.index === owner.currentCostume) ?? entries[0];
  switch (change.type) {
    case "activate":
      if (owner.currentCostume === index) return false;
      owner.currentCostume = index;
      return name;
    case "duplicate":
    case "copy": {
      const destination = change.type === "copy" ? findArtworkOwner(manifest, change.targetName) : owner;
      if (!destination || (change.type === "copy" && (owner.isStage || destination.isStage || destination === owner))) return false;
      const costumes = destination.costumes ?? [];
      if (!Array.isArray(costumes)) return false;
      const copyName = uniqueAssetName(costumes, name);
      costumes.push({ ...structuredClone(entry), name: copyName, dartsnutCostumeId: crypto.randomUUID() });
      destination.costumes = costumes;
      return copyName;
    }
    case "rename": {
      const requested = change.name.trim();
      if (!requested || requested === name) return false;
      const nextName = uniqueAssetName(owner.costumes, requested, entry);
      if (nextName === name) return false;
      const oldKey = appearanceLookupKey(name);
      const oldNameWasUnique = entries.filter((candidate) => appearanceLookupKey(candidate.name) === oldKey).length === 1;
      entry.name = nextName;
      if (!oldNameWasUnique) return nextName;
      if (owner.isStage === true) {
        for (const candidate of manifest.targets as unknown[]) {
          const target = recordOf(candidate);
          if (target) renameReferences(target, true, name, nextName);
        }
      } else {
        renameReferences(owner, false, name, nextName);
      }
      return nextName;
    }
    case "move": {
      const other = entries[position + change.by];
      if (!other) return false;
      [owner.costumes[index], owner.costumes[other.index]] = [owner.costumes[other.index], owner.costumes[index]];
      owner.currentCostume = active.index === index ? other.index : active.index === other.index ? index : active.index;
      return name;
    }
    case "delete": {
      const neighbour = entries[position + 1] ?? entries[position - 1];
      if (!neighbour) return false;
      owner.costumes.splice(index, 1);
      const kept = active.index === index ? neighbour.index : active.index;
      owner.currentCostume = kept > index ? kept - 1 : kept;
      return neighbour.name;
    }
  }
}

/** Update only the entry the caller read, never other entries sharing its source bytes. */
export function replaceAppearance(
  manifest: ScratchManifest,
  appearance: ScratchAppearance,
  next: PreparedScratchAsset,
  placement?: ScratchArtworkPlacement,
): boolean {
  const { owner, entry } = appearance[ownedEntry];
  if (!Array.isArray(manifest.targets) || !manifest.targets.includes(owner)
    || !Array.isArray(owner.costumes) || !owner.costumes.includes(entry) || memberOf(entry) !== appearance.memberName) return false;
  if (entry.md5ext === next.md5ext && (!placement || (
    entry.bitmapResolution === placement.bitmapResolution && entry.rotationCenterX === placement.rotationCenterX && entry.rotationCenterY === placement.rotationCenterY
  ))) return false;
  Object.assign(entry, { assetId: next.assetId, md5ext: next.md5ext, dataFormat: next.dataFormat }, placement);
  return true;
}
