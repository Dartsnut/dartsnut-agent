import type { CommunityCategoryOption, CommunityControlOption, CommunitySizeOption, CommunityWorkspaceDefaults } from "@dartsnut/desktop-contracts";

export const emptyWorkspace: CommunityWorkspaceDefaults = {
  eligible: false, appId: "", projectType: null, appName: "", version: "", description: "", widgetSize: "",
};

export type PublishForm = {
  appName: string;
  appId: string;
  categoryId: string;
  minPersonal: string;
  maxPersonal: string;
  controlValues: string[];
  widgetSize: string;
  version: string;
  description: string;
  fields: string;
};

export function defaultForm(workspace = emptyWorkspace): PublishForm {
  return {
    appName: workspace.appName || workspace.appId || "", appId: workspace.appId || "", categoryId: "",
    minPersonal: "", maxPersonal: "", controlValues: [], widgetSize: workspace.widgetSize || "",
    version: workspace.version || "1.0.0", description: workspace.description || "", fields: "",
  };
}

export function refreshCommunityDraft(
  current: PublishForm, workspace: CommunityWorkspaceDefaults,
  categories: CommunityCategoryOption[], controls: CommunityControlOption[], sizes: CommunitySizeOption[],
) {
  const base = defaultForm(workspace);
  const sameWorkspace = current.appId === base.appId;
  const matchingControls = sameWorkspace
    ? current.controlValues.filter((value) => controls.some((control) => control.value === value)) : [];
  return {
    ...(sameWorkspace ? current : base),
    categoryId: sameWorkspace && categories.some((category) => String(category.id) === current.categoryId)
      ? current.categoryId : String(categories[0]?.id || ""),
    controlValues: matchingControls.length ? matchingControls : controls[0]?.value ? [controls[0].value] : [],
    widgetSize: workspace.scratchRunTarget
      ? base.widgetSize : (sameWorkspace && current.widgetSize) || base.widgetSize || String(sizes[0]?.value || ""),
  };
}
