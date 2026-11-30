import { readFileSync, writeFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { ScratchEditorView } from "/Users/howlingpan/dev/dartsnut/dartsnut-agent/src/scratch/ScratchEditor";
import { orderedTargets, readProject } from "/Users/howlingpan/dev/dartsnut/dartsnut-agent/src/scratch/project";

type B = { opcode: string; next?: string | null; parent?: string | null; topLevel?: boolean; x?: number; y?: number; inputs?: Record<string, unknown>; fields?: Record<string, unknown> };

const blocks: Record<string, B> = {};

// one script per shape, laid out across the canvas
function script(x: number, y: number, chain: [string, B][]) {
  chain.forEach(([id, block], index) => {
    const [prevId] = index ? chain[index - 1] : [null];
    blocks[id] = {
      ...block,
      next: index + 1 < chain.length ? chain[index + 1][0] : null,
      parent: prevId,
      topLevel: index === 0,
      x,
      y,
    };
  });
}

// hat + stack + noop + unknown
script(24, 24, [
  ["hatFlag", { opcode: "event_whenflagclicked", inputs: { KEY_OPTION: [1, ["whenflagclicked", null]] }, fields: { KEY_OPTION: ["when flag clicked"] } }],
  ["move", { opcode: "motion_movesteps", inputs: { STEPS: [1, [4, "10"]] } }],
  ["turn", { opcode: "motion_turnright", inputs: { DEGREES: [1, [4, "15"]] } }],
  ["goto", { opcode: "motion_gotoxy", inputs: { X: [1, ["from_spin", "goto"]] } }],
  ["drum", { opcode: "music_playDrumForBeats", inputs: { DRUM: [1, [10, "1"]], BEATS: [1, [4, "0.25"]] } }],
  ["unknown", { opcode: "extension_nobody_declared" }],
]);

// if / else
script(24, 240, [
  ["hatKey", { opcode: "event_whenkeypressed", fields: { KEY_OPTION: ["space"] } }],
  ["ifelse", { opcode: "control_if_else", inputs: { CONDITION: [2, "lt"], SUBSTACK: [2, "ifChild"], SUBSTACK2: [2, "elseChild"] } }],
  ["lt", { opcode: "operator_lt", inputs: { OPERAND1: [3, [4, "1"]], OPERAND2: [3, [4, "2"]] } }],
  ["ifChild", { opcode: "looks_show", next: "wait" }],
  ["wait", { opcode: "control_wait", inputs: { DURATION: [1, [4, "1"]] } }],
  ["elseChild", { opcode: "looks_hide" }],
  ["stop", { opcode: "control_stop", fields: { STOP_OPTION: ["all"] } }],
]);

// forever (cap) with a nested reporter + boolean
script(360, 24, [
  ["forever", { opcode: "control_forever", inputs: { SUBSTACK: [2, "ifInner"] } }],
  ["ifInner", { opcode: "control_if", inputs: { CONDITION: [2, "and"], SUBSTACK: [2, "setx"] } }],
  ["and", { opcode: "operator_and", inputs: { OPERAND1: [2, "keydown"], OPERAND2: [2, "touching"] } }],
  ["keydown", { opcode: "sensing_keypressed", inputs: { KEY_OPTION: [1, ["space", null]] } }],
  ["touching", { opcode: "sensing_touchingobject", inputs: { TOUCHINGOBJECTMENU: [1, ["_mouse_", null]] } }],
  ["setx", { opcode: "motion_setx", inputs: { X: [3, "penx", [4, "0"]] } }],
  ["penx", { opcode: "pen_penDown" }],
]);

// define hat + call
script(360, 300, [
  ["def", { opcode: "procedures_definition", inputs: { custom_block: [1, "proto"] } }],
  ["proto", { opcode: "procedures_prototype", mutation: { proccode: "bounce %s" } }],
  ["say", { opcode: "looks_say", inputs: { MESSAGE: [1, [10, "hi"]] } }],
]);

// menu-ish and reporter-only script heads
script(640, 24, [
  ["whenclicked", { opcode: "event_whenthisspriteclicked" }],
  ["repeat", { opcode: "control_repeat", inputs: { TIMES: [1, [4, "10"]], SUBSTACK: [2, "changevar"] } }],
  ["changevar", { opcode: "data_changevariableby", fields: { VARIABLE: ["score"] }, inputs: { VALUE: [1, [4, "1"]] } }],
]);

const manifest = {
  targets: [
    {
      name: "Stage",
      isStage: true,
      blocks: {},
    },
    {
      name: "Specimen",
      isStage: false,
      blocks,
    },
  ],
};

const css = readFileSync("/Users/howlingpan/dev/dartsnut/dartsnut-agent/src/scratch/scratchEditor.css", "utf8");
const targets = orderedTargets(readProject(manifest));
const markup = renderToStaticMarkup(<ScratchEditorView fileName="shapes.sb3" targets={targets} />);
writeFileSync(
  "/tmp/blocks.html",
  `<!doctype html><meta charset="utf-8"><style>${css}
  html,body{margin:0;background:#f9f9f9;color:#575e75;font:12px/1.4 system-ui}
  .sb-editor{height:auto}
  </style><body><div style="height:auto">${markup}</div></body>`,
);
console.log("wrote /tmp/blocks.html");
