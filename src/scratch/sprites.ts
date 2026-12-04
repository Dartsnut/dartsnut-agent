import type { ScratchManifest } from "./edit";

type RecordValue = Record<string, unknown>;
const asObject = (value: unknown): RecordValue | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value as RecordValue : null;

const spriteMenuFields: Readonly<Record<string, string>> = {
  motion_goto_menu: "TO",
  motion_glideto_menu: "TO",
  motion_pointtowards_menu: "TOWARDS",
  control_create_clone_of_menu: "CLONE_OPTION",
  sensing_touchingobjectmenu: "TOUCHINGOBJECTMENU",
  sensing_distancetomenu: "DISTANCETOMENU",
  sensing_of_object_menu: "OBJECT",
};
const reservedNames = ["_mouse_", "_random_", "_myself_", "_edge_", "_stage_"];

export function addSprite(manifest: ScratchManifest): string | null {
  if (!Array.isArray(manifest.targets)) return null;
  const names = new Set<unknown>();
  let layerOrder = 0;
  for (const candidate of manifest.targets) {
    const target = asObject(candidate);
    if (!target) continue;
    names.add(target.name);
    if (target.isStage === true && Array.isArray(target.layerOrder)) {
      for (const name of target.layerOrder) names.add(name);
    } else if (typeof target.layerOrder === "number" && Number.isFinite(target.layerOrder)) {
      layerOrder = Math.max(layerOrder, target.layerOrder);
    }
  }
  let index = 1;
  while (names.has(`Sprite${index}`)) index += 1;
  const name = `Sprite${index}`;
  manifest.targets.push({
    name, isStage: false, blocks: {}, comments: {}, broadcasts: {}, variables: {}, lists: {},
    costumes: [], sounds: [], currentCostume: 0, volume: 100, layerOrder: layerOrder + 1,
    visible: true, x: 0, y: 0, size: 100, direction: 90, draggable: false, rotationStyle: "all around",
  });
  return name;
}

export function renameSprite(manifest: ScratchManifest, oldName: string, name: string): boolean {
  if (!name.trim() || name === oldName || reservedNames.includes(name) || !Array.isArray(manifest.targets)) return false;
  const targets = manifest.targets.map(asObject);
  const sprite = targets.find((target) => target?.name === oldName && target.isStage !== true);
  if (!sprite || targets.some((target) => target?.name === name)) return false;
  sprite.name = name;
  for (const target of targets) {
    if (!target) continue;
    if (target.isStage === true && Array.isArray(target.layerOrder)) {
      target.layerOrder = target.layerOrder.map((entry) => entry === oldName ? name : entry);
    }
    const blocks = asObject(target.blocks);
    if (!blocks) continue;
    for (const entry of Object.values(blocks)) {
      const block = asObject(entry);
      if (typeof block?.opcode !== "string" || !Object.hasOwn(spriteMenuFields, block.opcode)) continue;
      const value = asObject(block.fields)?.[spriteMenuFields[block.opcode]];
      if (Array.isArray(value) && value[0] === oldName) value[0] = name;
    }
  }
  if (Array.isArray(manifest.monitors)) {
    for (const entry of manifest.monitors) {
      const monitor = asObject(entry);
      if (monitor?.spriteName === oldName) monitor.spriteName = name;
      if (monitor?.opcode === "sensing_of") {
        const params = asObject(monitor.params);
        if (params?.OBJECT === oldName) params.OBJECT = name;
      }
    }
  }
  return true;
}

export function deleteSprite(manifest: ScratchManifest, name: string): boolean {
  if (!Array.isArray(manifest.targets)) return false;
  const index = manifest.targets.findIndex((entry) => {
    const target = asObject(entry);
    return target?.name === name && target.isStage !== true;
  });
  if (index < 0) return false;
  manifest.targets.splice(index, 1);
  for (const entry of manifest.targets) {
    const target = asObject(entry);
    if (target?.isStage === true && Array.isArray(target.layerOrder)) {
      target.layerOrder = target.layerOrder.filter((entry) => entry !== name);
    }
  }
  if (Array.isArray(manifest.monitors)) {
    manifest.monitors = manifest.monitors.filter((entry) => asObject(entry)?.spriteName !== name);
  }
  return true;
}
