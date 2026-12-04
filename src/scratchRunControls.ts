import type { ProjectType } from "@dartsnut/desktop-contracts";

/**
 * Flag and Stop act on a *running* Scratch project whose first frame has
 * arrived. Before that frame there is no project on screen to restart, and the
 * engine is still preparing — the commands would land on a process that has not
 * read its project yet.
 */
export function canControlScratchRun(
  projectType: ProjectType | null,
  running: boolean,
  frameArrived: boolean,
): boolean {
  return projectType === "scratch" && running && frameArrived;
}
