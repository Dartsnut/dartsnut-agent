import artifact from "./vocabulary.json";
import { DEFAULT_SCRATCH_RUN_TARGET, SCRATCH_RUN_TARGETS, type ScratchRunTarget } from "./runTarget";

/**
 * The block vocabulary: one generated table (scripts/gen-block-vocabulary.mjs,
 * #33) that the palette, the noop marks and the block renderer all read
 * (ADR-0006). Nothing here is hand-written, so the editor and the engine cannot
 * disagree about what runs.
 */

export type BlockShape = "hat" | "cap" | "stack" | "boolean" | "reporter" | "menu";

export interface BlockArgument {
  /** Which message line the argument sits in — 0 is the block's own line, 1 the mouth's. */
  slot: number;
  type: string;
  name: string | null;
  check?: string | null | (string | null)[];
  options?: (string | null | (string | null)[])[];
  default?: string | number | null;
  /** A picture, not a value: drawn as an icon. */
  icon?: boolean;
  menu?: string;
}

export type ValueConnectionKind = "value" | "boolean";


export interface BlockDefinition {
  category: string;
  label: string;
  shape: BlockShape;
  args: BlockArgument[];
  /** The engine claims this opcode — Scratch has it and the device should. */
  supported: boolean;
  /** The engine dispatches it. False means the block is a noop on this device. */
  implemented: boolean;
  widgetInput?: "buttons" | "dart" | "microphone" | "text" | "audio" | "audio-wait";
  pointerInput?: readonly [input: string, menuOpcode: string];
  pointerMenu?: boolean;
}

export interface CategoryColour {
  primary: string;
  secondary: string;
  tertiary: string;
}

const blocks = artifact.blocks as unknown as Record<string, BlockDefinition>;
export const palette = artifact.palette as Record<string, CategoryColour>;

export function blockDefinition(opcode: string): BlockDefinition | undefined {
  return blocks[opcode];
}

/**
 * Whether the device does nothing when this block runs.
 *
 * An opcode the artifact has never heard of is a noop too: a project can carry
 * an extension this build predates, and silently drawing it as working code is
 * the one outcome the mark exists to prevent.
 */
export function isNoop(opcode: string): boolean {
  return blockDefinition(opcode)?.implemented !== true;
}

/** Three opcode prefixes are not spelled like their palette colour. */
const COLOUR_KEY: Record<string, string> = { sound: "sounds", operator: "operators", argument: "more", procedures: "more" };

/** The colour a block of this category is drawn in, or `more` for a category no palette entry names. */
export function categoryColour(category: string): CategoryColour {
  return palette[COLOUR_KEY[category] ?? category] ?? palette.more;
}

/** Every opcode the palette may offer, sorted so the UI does not reshuffle between loads. */
export function paletteOpcodes(runTarget: ScratchRunTarget = DEFAULT_SCRATCH_RUN_TARGET): string[] {
  const widget = SCRATCH_RUN_TARGETS[runTarget].role === "widget";
  // These menus are authored as shadows inside the blocks that own them.
  return Object.keys(blocks)
    .filter((opcode) => blocks[opcode].implemented && blocks[opcode].label.trim() !== ""
      && !opcode.endsWith("menu") && !opcode.startsWith("pen_menu_")
      && !["sensing_keyoptions", "looks_costume", "looks_backdrops"].includes(opcode)
      && !(widget && blocks[opcode].widgetInput))
    .sort();
}

/** The kind a value connection accepts, or null for non-value arguments. */
export function valueConnectionKind(argument: BlockArgument): ValueConnectionKind | null {
  if (argument.type === "input_boolean") return "boolean";
  if (argument.type !== "input_value") return null;
  const check = Array.isArray(argument.check) ? argument.check : [argument.check];
  return check.includes("Boolean") ? "boolean" : "value";
}

/**
 * The label a dropdown's stored value is shown as.
 *
 * scratch-blocks writes each option as `[label, value]` and the project holds
 * the value — `EFFECT` is `"COLOR"` while the block reads "color". An option
 * that is not a pair is its own label and value.
 */
export function menuLabel(options: BlockArgument["options"], value: string): string {
  for (const option of options ?? []) {
    if (Array.isArray(option) && option[1] === value) return String(option[0] ?? value);
  }
  return value;
}
