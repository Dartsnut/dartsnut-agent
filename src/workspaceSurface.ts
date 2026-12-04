import type { BootstrapState, ProjectKind } from "@dartsnut/desktop-contracts";

/**
 * Which surface a workspace calls for, decided from the backend's project kind.
 *
 * A Scratch project has no chat: no composer, no persona, no agent. The block
 * editor takes the chat rail's column and the emulator keeps its own pane, so
 * the two sit side by side (ADR-0006, #37).
 */
export type WorkspaceSurface = "scratch-editor" | "chat" | "none";

type ProjectKindSource = Pick<BootstrapState, "projectKind">;

/** Read the backend's kind. `null` in, `null` out: no bootstrap, no kind. */
export function workspaceProjectKind(
  bootstrap: ProjectKindSource | null | undefined,
): ProjectKind | null {
  return bootstrap?.projectKind ?? null;
}

export function isScratchWorkspace(
  bootstrap: ProjectKindSource | null | undefined,
): boolean {
  return workspaceProjectKind(bootstrap) === "scratch";
}

/** The left-hand surface. Never infers kind from eligibility or a missing chat. */
export function resolveWorkspaceSurface(
  bootstrap: ProjectKindSource | null | undefined,
): WorkspaceSurface {
  const kind = workspaceProjectKind(bootstrap);
  if (kind === null) return "none";
  return kind === "scratch" ? "scratch-editor" : "chat";
}

/** No chat exists for a Scratch project, so no persona can be offered for one. */
export function shouldShowPersonaPicker(
  bootstrap: ProjectKindSource | null | undefined,
  personaPhase: string,
): boolean {
  return personaPhase === "picking" && !isScratchWorkspace(bootstrap);
}

/**
 * The emulator pane is shown for every workspace with a root, Scratch included:
 * the editor took the chat rail's column, so the stage belongs to the pane, and
 * mounting it anywhere else would render the project twice.
 */
export function shouldShowEmulatorPane(
  bootstrap: Pick<BootstrapState, "projectKind" | "workspaceRoot"> | null | undefined,
  options: { runtimeSetupVisible: boolean },
): boolean {
  if (options.runtimeSetupVisible) return false;
  return Boolean(bootstrap?.workspaceRoot);
}
