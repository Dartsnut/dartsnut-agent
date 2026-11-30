import type { BootstrapState, ProjectKind } from "@dartsnut/desktop-contracts";

/**
 * Which surface a workspace calls for, decided from the backend's project kind.
 *
 * A Scratch project has no chat: no composer, no persona, no agent. It shows the
 * running project instead — the emulator, at full body width. The vendored block
 * editor that used to live here is being deleted (#36); until the in-app editor
 * lands, opening a Scratch workspace means watching it run.
 */
export type WorkspaceSurface = "scratch-emulator" | "chat" | "none";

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
  return kind === "scratch" ? "scratch-emulator" : "chat";
}

/**
 * The Scratch surface owns the whole body, so the chat rail's column constraint
 * must not apply to it.
 */
export function shouldUseFullBodyWidth(
  bootstrap: ProjectKindSource | null | undefined,
): boolean {
  return isScratchWorkspace(bootstrap);
}

/** No chat exists for a Scratch project, so no persona can be offered for one. */
export function shouldShowPersonaPicker(
  bootstrap: ProjectKindSource | null | undefined,
  personaPhase: string,
): boolean {
  return personaPhase === "picking" && !isScratchWorkspace(bootstrap);
}

/**
 * The side emulator pane is for Python projects, where the chat rail owns the
 * body. A Scratch project's body *is* the emulator, so mounting the aside as
 * well would render the same project twice.
 */
export function shouldShowEmulatorPane(
  bootstrap: Pick<BootstrapState, "projectKind" | "workspaceRoot"> | null | undefined,
  options: { runtimeSetupVisible: boolean },
): boolean {
  if (options.runtimeSetupVisible) return false;
  if (!bootstrap?.workspaceRoot) return false;
  return !isScratchWorkspace(bootstrap);
}
