import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DataControls } from "./DataControls";
import { DataDialog } from "./DataDialog";
import type { ScratchData } from "./data";
import { paletteBlockSpec } from "./paletteDefaults";

const score: ScratchData = { kind: "variable", id: "score", name: "score", value: 0, owner: "Stage", isStage: true };
const turns: ScratchData = { kind: "list", id: "turns", name: "turns", value: [], owner: "Stage", isStage: true };

describe("Variables flyout layout", () => {
  it("places the create actions around their reporters and supported blocks", () => {
    const markup = renderToStaticMarkup(
      <DataControls
        data={[score, turns]}
        variableBlocks={[paletteBlockSpec("data_variable", score), paletteBlockSpec("data_setvariableto", score)]}
        listBlocks={[paletteBlockSpec("data_listcontents", turns), paletteBlockSpec("data_addtolist", turns)]}
        targetName="Cat"
        stageName="Stage"
        disabled={false}
        onCreate={() => null}
        onRename={() => false}
        onDelete={() => {}}
        countReferences={() => 0}
        onDragStart={() => () => {}}
      />,
    );
    const orderedParts = [
      ">Make a variable</button>",
      'data-opcode="data_variable"',
      'data-opcode="data_setvariableto"',
      ">Make a list</button>",
      'data-opcode="data_listcontents"',
      'data-opcode="data_addtolist"',
      "Manage variables and lists",
    ];
    const positions = orderedParts.map((part) => markup.indexOf(part));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
    expect(markup).not.toContain("sb-dialog");
  });
});

describe("the new-data dialog", () => {
  const dialog = (kind: "variable" | "list", stageName?: string) => renderToStaticMarkup(
    <DataDialog kind={kind} targetName="Cat" stageName={stageName} onCancel={() => {}} onCreate={() => "id"} />,
  );

  it("names the kind and offers both scopes when the sprite can own one", () => {
    const markup = dialog("variable", "Stage");
    expect(markup).toContain("New variable");
    expect(markup).toContain("For all sprites");
    expect(markup).toContain("For Cat only");
    expect(markup).toContain("Every sprite can read and change it");
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('aria-modal="true"');
    expect(markup).toContain("sb-dialog--variable");
  });

  it("hides the scope choice on the stage, where every name is already global", () => {
    expect(dialog("list", "Stage")).toContain("New list");
    expect(dialog("list")).not.toContain("For all sprites");
    expect(dialog("list")).toContain("sb-dialog--list");
  });
});
