import { appendImportedAsset, bytesToBase64, type PrepareScratchAssetResult, type ScratchAssetInput } from "./assetImport";
import { findArtworkOwner, replaceAppearance, type ScratchAppearance, type ScratchArtworkPlacement } from "./appearance";
import type { ScratchManifest } from "./edit";
import type { EditorSession, ScratchAssetAddition } from "./editorSession";
import type { ScratchProjectIdentity } from "./project";

const artworkMediaTypes = {
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
} as const;

export type ScratchArtworkSource = Readonly<{
  dataFormat: keyof typeof artworkMediaTypes;
  bytesBase64: string;
}>;
export type ScratchArtworkResult =
  | ({ ok: true } & ScratchArtworkSource)
  | { ok: false; reason: string; message: string };
export type ReadScratchArtwork = (payload: ScratchProjectIdentity & { memberName: string }) => Promise<ScratchArtworkResult>;

export type ArtworkFile = {
  fileName: string;
  /** Run inside the shared pending-edit barrier, including file reads and encoding. */
  bytes: () => Uint8Array | Promise<Uint8Array>;
  placement?: ScratchArtworkPlacement;
};

export type ScratchArtwork = {
  read: (memberName: string) => Promise<ScratchArtworkSource>;
  append: (targetName: string, file: ArtworkFile) => Promise<string | false>;
  replace: (entry: ScratchAppearance, file: ArtworkFile) => Promise<boolean>;
};

/** Only use as an image source. Never insert an archive SVG into the document. */
export function artworkImageUrl(source: ScratchArtworkSource): string {
  return `data:${artworkMediaTypes[source.dataFormat]};base64,${source.bytesBase64}`;
}

export function createScratchArtwork({ identity, session, getManifest, edit, isLocked, read, prepare }: {
  identity: ScratchProjectIdentity;
  session: EditorSession;
  getManifest: () => ScratchManifest;
  edit: <T>(change: (draft: ScratchManifest) => T, additions?: readonly ScratchAssetAddition[]) => T;
  isLocked: () => boolean;
  read: ReadScratchArtwork;
  prepare: (payload: ScratchAssetInput) => Promise<PrepareScratchAssetResult>;
}): ScratchArtwork {
  // The chosen image and one or more thumbnail entries can reference the same bytes.
  const inFlight = new Map<string, Promise<ScratchArtworkSource>>();
  const stage = async (file: ArtworkFile) => {
    const bytesBase64 = bytesToBase64(await file.bytes());
    const result = await prepare({ kind: "costume", fileName: file.fileName, bytesBase64 });
    if (!result.ok) throw new Error(result.message || result.reason);
    return { asset: result.asset, additions: [{ name: result.asset.md5ext, bytesBase64 }] };
  };
  return {
    read(memberName) {
      const pending = session.pendingAsset(memberName);
      if (pending) {
        const format = memberName.split(".").pop() as ScratchArtworkSource["dataFormat"];
        if (Object.hasOwn(artworkMediaTypes, format)) return Promise.resolve({ bytesBase64: pending.bytesBase64, dataFormat: format });
      }
      const existing = inFlight.get(memberName);
      if (existing) return existing;
      const loading = read({ ...identity, memberName }).then((result) => {
        if (!result.ok) throw new Error(result.message || result.reason);
        return result;
      }).finally(() => inFlight.delete(memberName));
      inFlight.set(memberName, loading);
      return loading;
    },
    async append(targetName, file) {
      if (isLocked()) return false;
      const owner = findArtworkOwner(getManifest(), targetName);
      if (!owner) return false;
      return session.runPending(async () => {
        const { asset, additions } = await stage(file);
        return edit((draft) => {
          if (!Array.isArray(draft.targets) || !draft.targets.includes(owner) || typeof owner.name !== "string") return false;
          return appendImportedAsset(draft, owner.name, "costume", { ...asset, ...file.placement });
        }, additions);
      });
    },
    async replace(entry, file) {
      if (isLocked()) return false;
      return session.runPending(async () => {
        const { asset, additions } = await stage(file);
        return edit((draft) => replaceAppearance(draft, entry, asset, file.placement), additions);
      });
    },
  };
}
