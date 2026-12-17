import type { ScratchRunTarget } from "@dartsnut/desktop-contracts";
export type { ScratchRunTarget } from "@dartsnut/desktop-contracts";

export const SCRATCH_RUN_TARGETS = {
  "128x160": { role: "game", width: 128, height: 160, label: "Game 128×160" },
  "128x128": { role: "widget", width: 128, height: 128, label: "Widget 128×128" },
  "128x64": { role: "widget", width: 128, height: 64, label: "Widget 128×64" },
  "64x32": { role: "widget", width: 64, height: 32, label: "Widget 64×32" },
} as const satisfies Record<ScratchRunTarget, { role: "game" | "widget"; width: number; height: number; label: string }>;

export const DEFAULT_SCRATCH_RUN_TARGET = "128x160" satisfies ScratchRunTarget;
