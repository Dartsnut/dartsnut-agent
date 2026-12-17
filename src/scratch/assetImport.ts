import type { ScratchManifest } from "./edit";

export type ScratchAssetKind = "costume" | "sound";
export type ScratchAssetInput = { fileName: string; kind: ScratchAssetKind; bytesBase64: string };
export type PreparedScratchAsset = Record<string, unknown> & {
  name: string;
  assetId: string;
  dataFormat: string;
  md5ext: string;
};
export type PrepareScratchAssetResult =
  | { ok: true; asset: PreparedScratchAsset }
  | { ok: false; reason: string; message: string };

export function uniqueAssetName(entries: readonly unknown[], requested: string, except?: unknown): string {
  const used = new Set<unknown>();
  for (const entry of entries) {
    if (entry !== except) used.add((entry as { name?: unknown } | null)?.name);
  }
  let name = requested;
  for (let suffix = 2; used.has(name); suffix += 1) name = `${requested} ${suffix}`;
  return name;
}

export function appendImportedAsset(
  manifest: ScratchManifest,
  targetName: string,
  kind: ScratchAssetKind,
  asset: PreparedScratchAsset,
): string {
  const target = Array.isArray(manifest.targets)
    ? manifest.targets.find((candidate) => candidate?.name === targetName)
    : undefined;
  if (!target) throw new Error("The selected sprite no longer exists.");
  const key = kind === "costume" ? "costumes" : "sounds";
  const list = target[key] ?? [];
  if (!Array.isArray(list)) throw new Error(`The selected sprite has invalid ${key}.`);
  const name = uniqueAssetName(list, asset.name);
  list.push({ ...asset, name });
  target[key] = list;
  return name;
}

export async function readLocalScratchFile(file: File): Promise<Uint8Array<ArrayBuffer>> {
  if (file.size > 32 * 1024 * 1024) throw new Error("File exceeds the 32 MiB limit.");
  return new Uint8Array(await file.arrayBuffer());
}

/** Encodes browser-selected bytes without reading a native filesystem path. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}
