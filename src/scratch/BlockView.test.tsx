import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BlockStack, PaletteBlock } from "./BlockView";
import { readProject } from "./project";

const manifest = {
  targets: [
    {
      name: "Specimen",
      blocks: {
        hat: { opcode: "event_whenflagclicked", next: "show", parent: null, topLevel: true, x: 0, y: 0, inputs: {}, fields: {} },
        show: { opcode: "looks_show", next: "music", parent: "hat", inputs: {}, fields: {} },
        music: {
          opcode: "music_playDrumForBeats",
          next: "unknown",
          parent: "show",
          inputs: { DRUM: [1, [10, "1"]], BEATS: [1, [4, "0.25"]] },
          fields: {},
        },
        unknown: { opcode: "extension_nobody_declared", next: null, parent: "music", inputs: {}, fields: {} },
      },
    },
  ],
};

describe("drawing a stack", () => {
  const target = readProject(manifest).targets[0];
  const markup = renderToStaticMarkup(<BlockStack target={target} headId="hat" />);

  it("draws the project's own values, not the vocabulary's defaults", () => {
    expect(markup).toContain("play drum");
    expect(markup).toContain("0.25");
  });

  it("marks what the device does not run, in place, and keeps the stack intact", () => {
    // Two of the four blocks are noops: one the engine does not implement, one
    // the vocabulary has never heard of (ADR-0006). Neither may be dropped.
    expect(markup.match(/sb-block--noop/g)).toHaveLength(2);
    expect(markup).toContain("noop");
    expect(markup).toContain("extension_nobody_declared");
    // A label split by a placeholder is several text spans, so match the opcode.
    expect(markup).toContain(`data-opcode="event_whenflagclicked"`);
  });

  it("leaves a block the device runs unmarked", () => {
    expect(markup).toMatch(/data-opcode="looks_show"/);
    expect(markup).not.toMatch(/sb-block--noop"[^>]*data-opcode="looks_show"/);
  });
});

describe("drawing a palette entry", () => {
  it("shows a supported block with its real label and an empty slot", () => {
    const markup = renderToStaticMarkup(<PaletteBlock opcode="motion_movesteps" />);
    expect(markup).toContain("move");
    expect(markup).toContain("steps");
    expect(markup).toContain("sb-slot--empty");
    expect(markup).not.toContain("sb-block--noop");
  });
});
