import { describe, expect, it } from "vitest";
import { canStartOrReloadEmulator, emulatorFrameFeed, isResolvedEmulatorWorkspace, isRunningProcessWorkspaceMismatch, isWidgetConfigForWorkspace, resolveEmulatorProjectType, shouldShowWidgetParams, shouldShowWorkspaceFaultLabel } from "./emulatorProjectUi";

describe("emulator project UI", () => {
  it("shows a changed Scratch target locally even while the old device feed stays active", () => {
    expect(emulatorFrameFeed(true, "128x160", "128x160")).toBe("device");
    expect(emulatorFrameFeed(true, "64x32", "128x160")).toBe("local");
    expect(emulatorFrameFeed(true, "64x32", "64x32")).toBe("device");
    expect(emulatorFrameFeed(false, "64x32", "64x32")).toBe("local");
    expect(emulatorFrameFeed(true)).toBe("device");
  });

  it("hides widget params for games despite a stale ready config", () => {
    expect(shouldShowWidgetParams("game", "ready")).toBe(false);
    expect(shouldShowWidgetParams("GAME", "ready")).toBe(false);
  });

  it("shows widget params for widgets", () => {
    expect(shouldShowWidgetParams("widget", "not_widget")).toBe(true);
  });

  it("uses config readiness only until project type resolves", () => {
    expect(shouldShowWidgetParams("scratch", "ready")).toBe(false);
    expect(shouldShowWidgetParams(null, "ready")).toBe(true);
    expect(shouldShowWidgetParams(null, "not_widget")).toBe(false);
  });

  it("enables start/reload when an active workspace is available", () => {
    expect(canStartOrReloadEmulator("/projects/demo")).toBe(true);
    expect(canStartOrReloadEmulator("  ")).toBe(false);
  });

  it("rejects config from previous workspace", () => {
    expect(isWidgetConfigForWorkspace("/projects/old/conf.json", "/projects/new")).toBe(false);
    expect(isWidgetConfigForWorkspace("C:\\projects\\new\\conf.json", "C:\\projects\\new")).toBe(true);
  });

  it("does not show stale emulator type during workspace switch", () => {
    expect(isResolvedEmulatorWorkspace("/projects/old", "/projects/new")).toBe(false);
    expect(isResolvedEmulatorWorkspace(null, "/projects/new")).toBe(true);
  });

  it("keeps running process type authoritative for card selection", () => {
    expect(resolveEmulatorProjectType("game", true, "/projects/old", "widget", "/projects/new")).toBe("game");
    expect(resolveEmulatorProjectType("widget", true, "/projects/old", "game", "/projects/new")).toBe("widget");
    // A Scratch project is a known kind: the panel shows it as Scratch and
    // offers the dart controls it accepts on device.
    expect(resolveEmulatorProjectType(null, false, null, "scratch", "/projects/demo")).toBe("scratch");
    expect(resolveEmulatorProjectType("scratch", true, "/projects/demo", null, "/projects/demo")).toBe("scratch");
    expect(resolveEmulatorProjectType("game", false, "/projects/old", "widget", "/projects/new")).toBe("widget");
  });

  it("detects a running process from another workspace", () => {
    expect(isRunningProcessWorkspaceMismatch(true, "/projects/old", "/projects/new")).toBe(true);
    expect(isRunningProcessWorkspaceMismatch(true, "/projects/new", "/projects/new")).toBe(false);
    expect(isRunningProcessWorkspaceMismatch(false, "/projects/old", "/projects/new")).toBe(false);
    expect(isRunningProcessWorkspaceMismatch(true, null, "/projects/new")).toBe(false);
  });

  it("shows the workspace fault label only for a faulted workspace", () => {
    expect(shouldShowWorkspaceFaultLabel("missing_main_py", false)).toBe(true);
    expect(shouldShowWorkspaceFaultLabel(null, false)).toBe(false);
  });

  it("lets a running foreign workspace outrank the workspace fault label", () => {
    expect(shouldShowWorkspaceFaultLabel("missing_main_py", true)).toBe(false);
  });

  it("disables start and reload while the workspace is faulted", () => {
    expect(canStartOrReloadEmulator("/projects/demo")).toBe(true);
    expect(canStartOrReloadEmulator("/projects/demo", { workspaceFaulted: true })).toBe(false);
  });

});
