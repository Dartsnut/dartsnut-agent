import type { ScratchManifest } from "./edit";

export const ROTATION_STYLES = ["all around", "left-right", "don't rotate"] as const;

export type SpriteProperties = {
  x: number;
  y: number;
  size: number;
  direction: number;
  rotationStyle: (typeof ROTATION_STYLES)[number];
  visible: boolean;
};

const defaults: SpriteProperties = {
  x: 0, y: 0, size: 100, direction: 90, rotationStyle: "all around", visible: true,
};
const keys = Object.keys(defaults) as (keyof SpriteProperties)[];

function findSprite(manifest: ScratchManifest, name: string): Record<string, unknown> | null {
  if (!Array.isArray(manifest.targets)) return null;
  let found: Record<string, unknown> | null = null;
  for (const target of manifest.targets) {
    if (!target || target.isStage || target.name !== name) continue;
    if (found) return null;
    found = target;
  }
  return found;
}

function parseProperty(key: keyof SpriteProperties, value: unknown): SpriteProperties[keyof SpriteProperties] | null {
  if (key === "visible") return typeof value === "boolean" ? value : null;
  if (key === "rotationStyle") return ROTATION_STYLES.find((style) => style === value) ?? null;
  if (typeof value === "string" && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) {
    value = Number(value);
  }
  return typeof value === "number" && Number.isFinite(value) && (key !== "size" || value >= 0) ? value : null;
}

export function readSpriteProperties(manifest: ScratchManifest, name: string): SpriteProperties | null {
  const sprite = findSprite(manifest, name);
  if (!sprite) return null;
  const properties: Record<keyof SpriteProperties, SpriteProperties[keyof SpriteProperties]> = { ...defaults };
  for (const key of keys) {
    const raw = sprite[key];
    const value = typeof raw === typeof defaults[key] ? parseProperty(key, raw) : null;
    if (value !== null) properties[key] = value;
  }
  return properties as SpriteProperties;
}

/** A valid edit writes exactly one authored field; null means invalid input. */
export function updateSpriteProperty(manifest: ScratchManifest, name: string, key: keyof SpriteProperties, input: unknown): boolean | null {
  const sprite = findSprite(manifest, name);
  if (!sprite) return false;
  const value = parseProperty(key, input);
  if (value === null) return null;
  if (value === (sprite[key] ?? defaults[key])) return false;
  sprite[key] = value;
  return true;
}
