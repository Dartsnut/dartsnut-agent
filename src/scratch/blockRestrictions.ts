import { fieldText, inputValue, type ScratchBlock, type ScratchTarget } from "./project";

export type BlockNotice = { label: string; reason: string };

const BUTTONS = { label: "no buttons", reason: "Widgets receive no button presses." };
const DARTS = { label: "no darts", reason: "Widgets receive no dart hits, so there is no dart pointer." };
const MICROPHONE = { label: "no microphone", reason: "Widgets have no microphone input." };
const TEXT = { label: "no text input", reason: "Widgets accept no text input; answers stay empty." };
const SILENT = { label: "silent", reason: "Widgets do not play audio." };
const SILENT_WAIT = { label: "silent wait", reason: "Widgets play no audio, but this block still waits for the sound’s duration." };
const DART_EVENT = { label: "no darts", reason: "Widgets do not broadcast dart hits. A script can still send the dart broadcast." };

const WIDGET_INPUT: Partial<Record<string, BlockNotice>> = {
  event_whenkeypressed: BUTTONS,
  sensing_keypressed: BUTTONS,
  event_whenstageclicked: DARTS,
  event_whenthisspriteclicked: DARTS,
  sensing_mousedown: DARTS,
  sensing_mousex: DARTS,
  sensing_mousey: DARTS,
  sensing_loud: MICROPHONE,
  sensing_loudness: MICROPHONE,
  sensing_askandwait: TEXT,
  sensing_answer: TEXT,
};

export function widgetOpcodeNotice(opcode: string, category?: string): BlockNotice | undefined {
  if (category === "sound") return opcode === "sound_playuntildone" ? SILENT_WAIT : SILENT;
  return WIDGET_INPUT[opcode];
}

const POINTER_INPUT: Partial<Record<string, readonly [input: string, menuOpcode: string]>> = {
  motion_goto: ["TO", "motion_goto_menu"],
  motion_glideto: ["TO", "motion_glideto_menu"],
  motion_pointtowards: ["TOWARDS", "motion_pointtowards_menu"],
  sensing_touchingobject: ["TOUCHINGOBJECTMENU", "sensing_touchingobjectmenu"],
  event_whentouchingobject: ["TOUCHINGOBJECTMENU", "sensing_touchingobjectmenu"],
  sensing_distanceto: ["DISTANCETOMENU", "sensing_distancetomenu"],
};
const pointerMenus = new Set(Object.values(POINTER_INPUT).map((entry) => entry?.[1]));

export function widgetCanAuthor(opcode: string, sprites: readonly string[]): boolean {
  const pointer = POINTER_INPUT[opcode];
  return !pointer || pointer[1] === "sensing_touchingobjectmenu" || sprites.length !== 0;
}

export function widgetBlockNotice(target: ScratchTarget, block: ScratchBlock): BlockNotice | undefined {
  if (block.opcode === "event_whengreaterthan" && fieldText(block, "WHENGREATERTHANMENU").trim().toLowerCase() === "loudness") {
    return MICROPHONE;
  }
  if (block.opcode === "event_whenbroadcastreceived" && fieldText(block, "BROADCAST_OPTION").trim().toLowerCase() === "dart") {
    return DART_EVENT;
  }
  const pointer = POINTER_INPUT[block.opcode];
  if (!pointer) return;
  const [name, menuOpcode] = pointer;
  const input = inputValue(target, block.inputs[name]);
  const menu = input.kind === "block" ? target.blocks[input.id] : undefined;
  const distance = block.opcode === "sensing_distanceto";
  const choice = distance && block.fields[name] ? fieldText(block, name)
    : menu?.opcode === menuOpcode ? fieldText(menu, name)
    : input.kind === "text" ? input.text
    : input.kind === "empty" && distance ? "_mouse_" : null;
  const wanted = block.opcode.startsWith("motion_") ? choice : choice?.trim().toLowerCase();
  if (wanted === "_mouse_" || wanted === "mouse-pointer") return DARTS;
}

// A widget can still use the timer, sense the edge, and target another sprite.
// The current imported value is rendered separately even when it is unavailable.
export function widgetMenuChoices(opcode: string, sprites: readonly string[]): [string, string][] | undefined {
  if (opcode === "event_whengreaterthan") return [["timer", "TIMER"]];
  if (!pointerMenus.has(opcode)) return;
  const options = sprites.map((name): [string, string] => [name, name]);
  if (opcode === "sensing_touchingobjectmenu") options.unshift(["edge", "_edge_"]);
  return options;
}
