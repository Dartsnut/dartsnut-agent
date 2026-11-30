import { describe, expect, it } from "vitest";
import { canControlScratchRun } from "./scratchRunControls";

describe("canControlScratchRun", () => {
  it("allows flag and stop on a running Scratch project with a frame", () => {
    expect(canControlScratchRun("scratch", true, true)).toBe(true);
  });

  it("stays off while the engine is starting or has painted nothing", () => {
    expect(canControlScratchRun("scratch", false, true)).toBe(false);
    expect(canControlScratchRun("scratch", true, false)).toBe(false);
  });

  it("is not offered to Python projects, which have no control file", () => {
    expect(canControlScratchRun("game", true, true)).toBe(false);
    expect(canControlScratchRun("widget", true, true)).toBe(false);
    expect(canControlScratchRun(null, true, true)).toBe(false);
  });
});
