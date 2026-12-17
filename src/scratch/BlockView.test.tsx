import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BlockStack, EditorContext, PaletteBlock, WidgetSpritesContext } from "./BlockView";
import { readProject, scriptsOf } from "./project";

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

it("explains widget-only behavior on imported scripts without dropping their blocks", () => {
  const imported = { targets: [{ name: "Stage", isStage: true, blocks: {
    flag: { opcode: "event_whenflagclicked", topLevel: true, next: "repeat" },
    repeat: { opcode: "control_repeat", parent: "flag", inputs: { TIMES: [1, [6, 2]], SUBSTACK: [2, "sound"] } },
    sound: { opcode: "sound_playuntildone", parent: "repeat", next: "move", inputs: { SOUND_MENU: [1, [10, "Imported chime"]] } },
    move: { opcode: "motion_movesteps", parent: "sound", next: "unsupported", inputs: { STEPS: [1, [4, 17]] } },
    unsupported: { opcode: "music_playDrumForBeats", parent: "move", inputs: { BEATS: [1, [4, 3]] } },
    key: { opcode: "event_whenkeypressed", topLevel: true, fields: { KEY_OPTION: ["space", null] }, y: 200 },
    timer: { opcode: "event_whengreaterthan", topLevel: true, fields: { WHENGREATERTHANMENU: ["TIMER", null] }, y: 300 },
    loudness: { opcode: "event_whengreaterthan", topLevel: true, fields: { WHENGREATERTHANMENU: ["LOUDNESS", null] }, y: 400 },
    touching: { opcode: "event_whentouchingobject", topLevel: true, inputs: { TOUCHINGOBJECTMENU: [1, "mouse"] }, y: 500 },
    mouse: { opcode: "sensing_touchingobjectmenu", shadow: true, parent: "touching", fields: { TOUCHINGOBJECTMENU: ["_mouse_", null] } },
  } }] };
  const before = JSON.stringify(imported);
  const target = readProject(imported).targets[0];
  const stacks = scriptsOf(target).map(({ id }) => <BlockStack key={id} target={target} headId={id} />);
  const widget = renderToStaticMarkup(<WidgetSpritesContext.Provider value={[]}>{stacks}</WidgetSpritesContext.Provider>);
  const game = renderToStaticMarkup(stacks);
  const blockIds = (html: string) => [...html.matchAll(/data-block-id="([^"]+)"/g)].map((match) => match[1]);
  expect(blockIds(widget)).toEqual(["flag", "repeat", "sound", "move", "unsupported", "key", "timer", "loudness", "touching", "mouse"]);
  expect(blockIds(game)).toEqual(blockIds(widget));
  expect(widget).toMatch(/title="[^"]*still waits for the sound’s duration\." data-opcode="sound_playuntildone"/);
  expect(widget).toMatch(/title="Widgets receive no button presses\." data-opcode="event_whenkeypressed"/);
  expect(widget).toMatch(/title="Widgets have no microphone input\." data-opcode="event_whengreaterthan" data-block-id="loudness"/);
  expect(widget).toMatch(/title="Widgets receive no dart hits[^"]*" data-opcode="event_whentouchingobject"/);
  expect(widget).not.toMatch(/title="Widgets have no microphone input\." data-opcode="event_whengreaterthan" data-block-id="timer"/);
  expect(widget).toContain("Imported chime");
  expect(game).not.toContain("still waits for the sound");
  expect(game).toContain("The device skips blocks marked noop.");
  expect(widget).toContain("The device skips blocks marked noop.");
  expect(JSON.stringify(imported)).toBe(before);
});

describe("opening a gap for a drop", () => {
  const target = readProject(manifest).targets[0];

  it("puts the marker between the block above and the block below", () => {
    const markup = renderToStaticMarkup(
      <BlockStack target={target} headId="hat" activeDrop="after:hat" markerOpcode="looks_say" />,
    );
    const marker = markup.indexOf("sb-marker");
    // The gap is after the hat and before the block it would push down.
    expect(marker).toBeGreaterThan(markup.indexOf(`data-opcode="event_whenflagclicked"`));
    expect(marker).toBeLessThan(markup.indexOf(`data-opcode="looks_show"`));
  });

  it("draws nothing when the drag is not over this stack", () => {
    const markup = renderToStaticMarkup(
      <BlockStack target={target} headId="hat" activeDrop="after:somewhere-else" markerOpcode="looks_say" />,
    );
    expect(markup).not.toContain("sb-marker");
  });

  it("fills an empty mouth with the gap rather than an empty slot", () => {
    const empty = readProject({
      targets: [{ name: "Specimen", blocks: { iff: { opcode: "control_if", next: null, parent: null, topLevel: true, x: 0, y: 0, inputs: {}, fields: {} } } }],
    }).targets[0];
    const markup = renderToStaticMarkup(
      <BlockStack target={empty} headId="iff" activeDrop="mouth:iff:SUBSTACK" markerOpcode="looks_say" />,
    );
    expect(markup).toContain("sb-marker");
    expect(markup).not.toContain("sb-mouth__empty");
  });
});

describe("where a C block offers a connection", () => {
  const target = readProject({
    targets: [
      {
        name: "Specimen",
        blocks: {
          hat: { opcode: "event_whenflagclicked", next: "iff", parent: null, topLevel: true, x: 0, y: 0, inputs: {}, fields: {} },
          iff: { opcode: "control_if", next: "show", parent: "hat", inputs: { SUBSTACK: [2, "inner"] }, fields: {} },
          inner: { opcode: "looks_hide", next: null, parent: "iff", inputs: {}, fields: {} },
          show: { opcode: "looks_show", next: null, parent: "iff", inputs: {}, fields: {} },
        },
      },
    ],
  }).targets[0];

  it("hangs a stack off its foot, not off its head row or its mouth's last block", () => {
    const markup = renderToStaticMarkup(<BlockStack target={target} headId="hat" />);
    // The foot is the only place a block can land below the whole C.
    expect(markup).toContain('sb-bar--foot" data-drop="after:iff"');
    // A block inside the mouth cannot have a stack hung off it in the C's name.
    expect(markup).not.toMatch(/sb-bar"[^>]*data-drop="after:iff"/);
  });

  it("opens the gap below the whole C when that is the connection", () => {
    const markup = renderToStaticMarkup(
      <BlockStack target={target} headId="hat" activeDrop="after:iff" markerOpcode="looks_say" />,
    );
    expect(markup.indexOf("sb-marker")).toBeGreaterThan(markup.indexOf("sb-bar--foot"));
    expect(markup.indexOf("sb-marker")).toBeLessThan(markup.indexOf(`data-opcode="looks_show"`));
  });
});

describe("drawing a palette entry", () => {
  it("shows the classic number shadow in a move block", () => {
    const markup = renderToStaticMarkup(<PaletteBlock opcode="motion_movesteps" />);
    expect(markup).toContain("move");
    expect(markup).toContain("steps");
    expect(markup).toContain('class="sb-slot">10</span>');
    expect(markup).not.toContain("sb-block--noop");
  });

  it("uses the flag and loop glyphs, with no tab below the forever cap", () => {
    const flag = renderToStaticMarkup(<PaletteBlock opcode="event_whenflagclicked" />);
    expect(flag).toContain('alt="green flag"');
    const forever = renderToStaticMarkup(<PaletteBlock opcode="control_forever" />);
    expect(forever.slice(forever.indexOf('class="sb-bar sb-bar--foot"'))).toContain('<img class="sb-block-icon"');
    expect(forever.match(/data-tab=/g)).toHaveLength(1);
  });

  it("draws the go to menu inside the palette block", () => {
    const markup = renderToStaticMarkup(<PaletteBlock opcode="motion_goto" />);
    expect(markup).toContain('data-opcode="motion_goto_menu"');
    expect(markup).toContain("random position");
  });
});


describe("value-slot drop targets", () => {
  it("marks the snapped value slot, not just the hovered slot", () => {
    const target = readProject({
      targets: [{ name: "Specimen", blocks: { move: { opcode: "motion_movesteps", next: null, parent: null, topLevel: true, x: 0, y: 0, inputs: { STEPS: [1, [4, "10"]] }, fields: {} } } }],
    }).targets[0];
    const markup = renderToStaticMarkup(
      <EditorContext.Provider value={{ setInput() {}, setField() {}, renameParameter() {}, remove() {} }}>
        <BlockStack target={target} headId="move" activeDrop="input:move:STEPS" markerOpcode="operator_add" />
      </EditorContext.Provider>,
    );
    expect(markup).toContain('sb-input-drop sb-input-drop--active" data-drop="input:move:STEPS"');
  });

  it("draws an empty Boolean socket without a text editor in the palette or canvas", () => {
    const target = readProject({
      targets: [{ name: "Specimen", blocks: { iff: { opcode: "control_if", inputs: {}, fields: {} } } }],
    }).targets[0];
    const markup = renderToStaticMarkup(
      <EditorContext.Provider value={{ setInput() {}, setField() {}, renameParameter() {}, remove() {} }}>
        <BlockStack target={target} headId="iff" activeDrop="input:iff:CONDITION" />
      </EditorContext.Provider>,
    );
    expect(markup).toContain('sb-input-drop--active" data-drop="input:iff:CONDITION" data-value-kind="boolean"><span class="sb-slot sb-slot--empty sb-slot--boolean"');
    expect(markup).not.toContain("<input");
    expect(renderToStaticMarkup(<PaletteBlock opcode="control_if" />)).toContain("sb-slot--boolean");
  });

  it.each([
    { opcode: "control_if", slot: "CONDITION", input: [2, "lifted"], visible: 'data-value-kind="boolean"><span class="sb-slot sb-slot--empty sb-slot--boolean"' },
    { opcode: "motion_movesteps", slot: "STEPS", input: [2, "lifted"], visible: 'data-value-kind="value"><span class="sb-slot sb-slot--empty"' },
    { opcode: "motion_movesteps", slot: "STEPS", input: [3, "lifted", [1, [4, "10"]]], visible: '<span class="sb-slot">10</span>' },
    { opcode: "motion_goto", slot: "TO", input: [3, "lifted", "menu"], visible: 'data-block-id="menu"' },
  ])("keeps the source socket open when lifting $opcode.$slot with $input", ({ opcode, slot, input, visible }) => {
    const target = readProject({ targets: [{ name: "Specimen", blocks: {
      source: { opcode, inputs: { [slot]: input } },
      lifted: { opcode: opcode === "control_if" ? "operator_equals" : "operator_add", parent: "source" },
      menu: { opcode: "motion_goto_menu", shadow: true, parent: "source", fields: { TO: ["_random_", null] } },
    } }] }).targets[0];
    const markup = renderToStaticMarkup(
      <EditorContext.Provider value={{ draggedHead: "lifted", setInput() {}, setField() {}, renameParameter() {}, remove() {} }}>
        <BlockStack target={target} headId="source" activeDrop={`input:source:${slot}`} />
      </EditorContext.Provider>,
    );
    expect(markup).toContain(visible);
    expect(markup).toContain(`sb-input-drop--active" data-drop="input:source:${slot}"`);
    expect(markup).not.toMatch(/data-value-occupied|data-block-id="lifted"/);
    expect(target.blocks.source.inputs[slot]).toEqual(input);
  });
  it("exposes inputs inside a nested reporter", () => {
    const target = readProject({
      targets: [{
        name: "Specimen",
        blocks: {
          say: { opcode: "looks_say", next: null, parent: null, topLevel: true, x: 0, y: 0, inputs: { MESSAGE: [3, "compare"] }, fields: {} },
          compare: { opcode: "operator_lt", next: null, parent: "say", inputs: { OPERAND1: [1, [4, "x"]], OPERAND2: [1, [4, "y"]] }, fields: {} },
        },
      }],
    }).targets[0];
    const markup = renderToStaticMarkup(
      <EditorContext.Provider value={{ setInput() {}, setField() {}, renameParameter() {}, remove() {} }}>
        <BlockStack target={target} headId="say" />
      </EditorContext.Provider>,
    );
    expect(markup).toContain('data-drop="input:compare:OPERAND1"');
    expect(markup).toContain('data-drop="input:compare:OPERAND2"');
  });
});

describe("drawing a custom block", () => {
  const manifest = {
    targets: [
      {
        name: "Specimen",
        blocks: {
          define: {
            opcode: "procedures_definition",
            next: null,
            parent: null,
            topLevel: true,
            x: 0,
            y: 0,
            inputs: { custom_block: [1, "proto"] },
            fields: {},
          },
          proto: {
            opcode: "procedures_prototype",
            next: null,
            parent: "define",
            shadow: true,
            inputs: {},
            fields: {},
            mutation: {
              proccode: "throw %s with %b",
              argumentids: '["input0","input1"]',
              argumentnames: '["power","spin"]',
              argumentdefaults: '["10","false"]',
            },
          },
          call: {
            opcode: "procedures_call",
            next: null,
            parent: null,
            topLevel: true,
            x: 0,
            y: 200,
            inputs: { input0: [1, [4, "7"]], input1: [2, [12, "false"]] },
            fields: {},
            mutation: {
              proccode: "throw %s with %b",
              argumentids: '["input0","input1"]',
              argumentnames: '["power","spin"]',
            },
          },
        },
      },
    ],
  };
  const target = readProject(manifest).targets[0];

  it("draws a call's arguments in place of the proccode's parameters", () => {
    const markup = renderToStaticMarkup(<BlockStack target={target} headId="call" />);
    expect(markup).toContain("throw");
    expect(markup).toContain("with");
    expect(markup).not.toContain("%s");
    // A read-only render has no editor context, so the slot is the literal.
    expect(markup).toContain(">7<");
    expect(markup).toContain(">false<");
  });

  it("draws a definition's parameters as the names it declared, and does not mark its prototype", () => {
    const markup = renderToStaticMarkup(<BlockStack target={target} headId="define" />);
    expect(markup).toContain("define");
    expect(markup).toContain("sb-field--param");
    expect(markup).toContain("power");
    expect(markup).toContain("spin");
    // The prototype is a shadow: the engine runs the definition it belongs to.
    expect(markup).not.toContain("sb-block--noop");
  });

  it("turns a parameter into an input only where something can edit it", () => {
    const edits: string[] = [];
    const editor = {
      setInput: () => {},
      setField: () => {},
      renameParameter: (proccode: string, index: number, name: string) => {
        edits.push(`${proccode}#${index}=${name}`);
      },
      remove: () => {},
    };
    const markup = renderToStaticMarkup(
      <EditorContext.Provider value={editor}>
        <BlockStack target={target} headId="define" />
      </EditorContext.Provider>,
    );
    // The name is a slot the user can type into, not a label.
    expect(markup).toContain("sb-slot--input");
    expect(markup).toContain('value="power"');
    expect(edits).toEqual([]);
  });
});

it("shows scoped variables by id and identifies dangling compact reporters", () => {
  const project = readProject({ targets: [
    { name: "Stage", isStage: true, variables: { score: ["points", 42] }, lists: { turns: ["turns", [1]] } },
    { name: "Cat", variables: { lives: ["lives", 3] }, blocks: {
      set: { opcode: "data_setvariableto", fields: { VARIABLE: ["old name", "score"] }, inputs: { VALUE: [2, [13, "old list", "deleted-id"]] } },
      loose: [12, "points", "score", 20, 30],
    } },
  ] });
  const target = project.targets[1];
  const markup = renderToStaticMarkup(
    <EditorContext.Provider value={{ setInput() {}, setField() {}, renameParameter() {}, remove() {} }}>
      <BlockStack target={target} headId="set" />
      <BlockStack target={target} headId="loose" />
    </EditorContext.Provider>,
  );
  expect(markup).toContain('<option value="score" selected="">points</option>');
  expect(markup).toContain('<option value="lives">lives</option>');
  expect(markup).not.toContain('<option value="turns">');
  expect(markup).toContain('data-opcode="data_listcontents"');
  expect(markup).toContain('sb-field--missing">old list (missing)');
  expect(markup).toContain('data-opcode="data_variable" data-block-id="loose"');
});
