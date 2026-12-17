import { expect, it } from "vitest";
import { defaultForm, emptyWorkspace, refreshCommunityDraft } from "./communityDraft";

it("refreshes target-dependent fields without discarding the release draft for the same workspace", () => {
  const work = { ...emptyWorkspace, eligible: true, appId: "bounce", appName: "Bounce", version: "1.0.0" };
  const existing = { ...defaultForm(work), version: "3.4.5", description: "Changelog", categoryId: "1", controlValues: ["darts"], appName: "My Art" };
  expect(refreshCommunityDraft(existing, { ...work, projectType: "widget", scratchRunTarget: "64x32", widgetSize: "64x32" },
    [{ id: 2, name: "Animation" }], [{ value: "auto", label: "Automatic" }], [],
  )).toMatchObject({ version: "3.4.5", description: "Changelog", appName: "My Art", categoryId: "2", controlValues: ["auto"], widgetSize: "64x32" });
});
