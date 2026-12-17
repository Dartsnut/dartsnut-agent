import { fieldText, inputValue, type ScratchBlock, type ScratchTarget } from "./project";
import { blockDefinition, isNoop, type BlockDefinition } from "./vocabulary";

export type BlockNotice = { label: string; reason: string };

const BUTTONS = { label: "no buttons", reason: "Widgets receive no button presses." };
const DARTS = { label: "no darts", reason: "Widgets receive no dart hits, so there is no dart pointer." };
const MICROPHONE = { label: "no microphone", reason: "Widgets have no microphone input." };
const TEXT = { label: "no text input", reason: "Widgets accept no text input; answers stay empty." };
const SILENT = { label: "silent", reason: "Widgets do not play audio." };
const SILENT_WAIT = { label: "silent wait", reason: "Widgets play no audio, but this block still waits for the sound’s duration." };
const DART_EVENT = { label: "no darts", reason: "Widgets do not broadcast dart hits. A script can still send the dart broadcast." };

const widgetInputs: Record<NonNullable<BlockDefinition["widgetInput"]>, BlockNotice> = {
  buttons: BUTTONS, dart: DARTS, microphone: MICROPHONE, text: TEXT, audio: SILENT, "audio-wait": SILENT_WAIT,
};
export const NOOP_NOTICE = { label: "noop", reason: "The device skips blocks marked noop. They stay in the project." };

export function scriptBlockNotice(target: ScratchTarget, block: ScratchBlock, widget: boolean): BlockNotice | undefined {
  if (block.shadow) return;
  if (isNoop(block.opcode)) return NOOP_NOTICE;
  if (!widget) return;
  const input = blockDefinition(block.opcode)?.widgetInput;
  return input ? widgetInputs[input] : widgetBlockNotice(target, block);
}


export function widgetCanAuthor(opcode: string, sprites: readonly string[]): boolean {
  const pointer = blockDefinition(opcode)?.pointerInput;
  return !pointer || Boolean(widgetMenuChoices(pointer[1], sprites)?.length);
}

function widgetBlockNotice(target: ScratchTarget, block: ScratchBlock): BlockNotice | undefined {
  if (block.opcode === "event_whengreaterthan" && fieldText(block, "WHENGREATERTHANMENU").trim().toLowerCase() === "loudness") {
    return MICROPHONE;
  }
  if (block.opcode === "event_whenbroadcastreceived" && fieldText(block, "BROADCAST_OPTION").trim().toLowerCase() === "dart") {
    return DART_EVENT;
  }
  const pointer = blockDefinition(block.opcode)?.pointerInput;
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
  if (!blockDefinition(opcode)?.pointerMenu) return;
  const options = sprites.map((name): [string, string] => [name, name]);
  if (opcode === "sensing_touchingobjectmenu") options.unshift(["edge", "_edge_"]);
  if (opcode === "motion_goto_menu" || opcode === "motion_glideto_menu") options.unshift(["random position", "_random_"]);
  return options;
}
