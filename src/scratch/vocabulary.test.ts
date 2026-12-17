import { describe, expect, it } from "vitest";

import { blockDefinition, categoryColour, isNoop, menuLabel, palette, paletteOpcodes } from "./vocabulary";

describe("the generated block vocabulary", () => {
  it("draws an opcode the engine runs as working code", () => {
    expect(isNoop("motion_movesteps")).toBe(false);
    expect(blockDefinition("motion_movesteps")?.label).toBe("move %1 steps");
    expect(blockDefinition("motion_movesteps")?.shape).toBe("stack");
  });

  it("marks a block the engine does not run, and one it has never heard of", () => {
    expect(isNoop("music_playDrumForBeats")).toBe(true);
    expect(isNoop("some_extension_nobody_shipped")).toBe(true);
  });

  it("gives a block from an extension the device does not carry a label and slots to draw", () => {
    const drum = blockDefinition("music_playDrumForBeats");
    expect(drum?.label).toBe("play drum %1 for %2 beats");
    expect(drum?.args.map((arg) => arg.name)).toEqual(["DRUM", "BEATS"]);
    expect(isNoop("music_playDrumForBeats")).toBe(true);
  });

  it("carries the shapes the renderer draws a silhouette from", () => {
    expect(blockDefinition("event_whenflagclicked")?.shape).toBe("hat");
    expect(blockDefinition("operator_and")?.shape).toBe("boolean");
    expect(blockDefinition("looks_costumenumbername")?.shape).toBe("reporter");
    expect(blockDefinition("data_itemoflist")?.shape).toBe("reporter");
    expect(blockDefinition("data_itemnumoflist")?.shape).toBe("reporter");
    // `forever` takes no block beneath it, and its mouth is the statement input.
    expect(blockDefinition("control_forever")?.shape).toBe("cap");
    expect(blockDefinition("control_forever")?.args).toContainEqual(expect.objectContaining({ type: "input_statement", slot: 1 }));
  });

  it("still describes imported variable and list monitor controls", () => {
    for (const opcode of ["data_showvariable", "data_hidevariable", "data_showlist", "data_hidelist"]) {
      expect(blockDefinition(opcode)).toMatchObject({ category: "data", shape: "stack" });
    }
  });

  it("gives every block the engine runs a colour to be drawn in", () => {
    const uncoloured = paletteOpcodes().filter((opcode) => !categoryColour(blockDefinition(opcode)!.category)?.primary);
    expect(uncoloured).toEqual([]);
  });

  it("marks set drag mode, the one mouse block with no gesture", () => {
    // ADR-0007: a dart hit is the pointer, so there is nothing for drag mode to
    // do on a panel, and the mark comes from the table rather than an override.
    expect(isNoop("sensing_setdragmode")).toBe(true);
    expect(paletteOpcodes()).not.toContain("sensing_setdragmode");
  });

  it("offers the palette only what the device can run", () => {
    expect(paletteOpcodes()).toContain("pen_stamp");
    // A palette entry is a block you can read: the shadow menus and an empty
    // custom call have no label to draw.
    expect(paletteOpcodes().filter((opcode) => blockDefinition(opcode)!.label.trim() === "")).toEqual([]);
    expect(paletteOpcodes()).not.toContain("music_playDrumForBeats");
    expect(paletteOpcodes().length).toBeGreaterThan(0);
  });

  it("offers games input and sound, but keeps widget animation, timing, and sensing", () => {
    const deviceInput = [
      "event_whenkeypressed", "event_whenstageclicked", "event_whenthisspriteclicked",
      "sensing_keypressed", "sensing_mousedown", "sensing_mousex", "sensing_mousey",
      "sensing_loudness", "sensing_askandwait", "sound_play", "sound_playuntildone",
    ];
    const display = [
      "event_whenflagclicked", "event_whengreaterthan", "event_whentouchingobject",
      "event_whenbroadcastreceived", "control_wait", "looks_nextcostume",
      "motion_movesteps", "sensing_touchingobject", "sensing_touchingcolor",
      "sensing_distanceto", "sensing_timer",
    ];
    expect(paletteOpcodes("128x160")).toEqual(expect.arrayContaining(deviceInput));
    for (const widget of ["128x128", "128x64", "64x32"] as const) {
      const opcodes = paletteOpcodes(widget);
      expect(opcodes.filter((opcode) => deviceInput.includes(opcode) || blockDefinition(opcode)?.category === "sound")).toEqual([]);
      expect(opcodes).toEqual(expect.arrayContaining(display));
    }
  });

  it("falls back to the custom-block colour for a category it has no colour for", () => {
    expect(categoryColour("nonexistent")).toBe(palette.more);
    expect(categoryColour("motion").primary).toMatch(/^#[0-9A-Fa-f]{6}$/);
  });

  it("shows a dropdown's value as the label scratch-blocks pairs with it", () => {
    const effect = blockDefinition("looks_changeeffectby")?.args[0];
    expect(menuLabel(effect?.options, "COLOR")).toBe("color");
    // a value the generated table does not list is shown as the file holds it
    expect(menuLabel(effect?.options, "GLOW")).toBe("GLOW");
    expect(menuLabel(undefined, "anything")).toBe("anything");
  });
});
