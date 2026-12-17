import type { ScratchData } from "./data";
import type { NewBlock } from "./edit";
import { blockDefinition, paletteOpcodes } from "./vocabulary";
import { widgetMenuChoices } from "./blockRestrictions";
import type { ScratchRunTarget } from "./runTarget";

// Literal shadows from Scratch GUI 4.0.4's toolbox, in SB3 primitive order.
const LITERALS: Record<string, Record<string, [type: number, value: string]>> = {
  motion_movesteps: { STEPS: [4, "10"] },
  motion_turnright: { DEGREES: [4, "15"] },
  motion_turnleft: { DEGREES: [4, "15"] },
  motion_gotoxy: { X: [4, "0"], Y: [4, "0"] },
  motion_glideto: { SECS: [4, "1"] },
  motion_glidesecstoxy: { SECS: [4, "1"], X: [4, "0"], Y: [4, "0"] },
  motion_pointindirection: { DIRECTION: [8, "90"] },
  motion_changexby: { DX: [4, "10"] },
  motion_changeyby: { DY: [4, "10"] },
  motion_setx: { X: [4, "0"] },
  motion_sety: { Y: [4, "0"] },
  looks_sayforsecs: { MESSAGE: [10, "Hello!"], SECS: [4, "2"] },
  looks_say: { MESSAGE: [10, "Hello!"] },
  looks_thinkforsecs: { MESSAGE: [10, "Hmm..."], SECS: [4, "2"] },
  looks_think: { MESSAGE: [10, "Hmm..."] },
  looks_changesizeby: { CHANGE: [4, "10"] },
  looks_setsizeto: { SIZE: [4, "100"] },
  looks_changeeffectby: { CHANGE: [4, "25"] },
  looks_seteffectto: { VALUE: [4, "0"] },
  looks_goforwardbackwardlayers: { NUM: [7, "1"] },
  sound_changeeffectby: { VALUE: [4, "10"] },
  sound_seteffectto: { VALUE: [4, "100"] },
  sound_changevolumeby: { VOLUME: [4, "-10"] },
  sound_setvolumeto: { VOLUME: [4, "100"] },
  event_whengreaterthan: { VALUE: [4, "10"] },
  control_wait: { DURATION: [5, "1"] },
  control_repeat: { TIMES: [6, "10"] },
  sensing_askandwait: { QUESTION: [10, "What's your name?"] },
  operator_add: { NUM1: [4, ""], NUM2: [4, ""] },
  operator_subtract: { NUM1: [4, ""], NUM2: [4, ""] },
  operator_multiply: { NUM1: [4, ""], NUM2: [4, ""] },
  operator_divide: { NUM1: [4, ""], NUM2: [4, ""] },
  operator_random: { FROM: [4, "1"], TO: [4, "10"] },
  operator_gt: { OPERAND1: [10, ""], OPERAND2: [10, "50"] },
  operator_lt: { OPERAND1: [10, ""], OPERAND2: [10, "50"] },
  operator_equals: { OPERAND1: [10, ""], OPERAND2: [10, "50"] },
  operator_letter_of: { LETTER: [6, "1"], STRING: [10, "apple"] },
  operator_join: { STRING1: [10, "apple "], STRING2: [10, "banana"] },
  operator_length: { STRING: [10, "apple"] },
  operator_contains: { STRING1: [10, "apple"], STRING2: [10, "a"] },
  operator_mod: { NUM1: [4, ""], NUM2: [4, ""] },
  operator_round: { NUM: [4, ""] },
  operator_mathop: { NUM: [4, ""] },
  data_setvariableto: { VALUE: [10, "0"] },
  data_changevariableby: { VALUE: [4, "1"] },
  data_addtolist: { ITEM: [10, "thing"] },
  data_deleteoflist: { INDEX: [7, "1"] },
  data_insertatlist: { INDEX: [7, "1"], ITEM: [10, "thing"] },
  data_replaceitemoflist: { INDEX: [7, "1"], ITEM: [10, "thing"] },
  data_itemoflist: { INDEX: [7, "1"] },
  data_itemnumoflist: { ITEM: [10, "thing"] },
  data_listcontainsitem: { ITEM: [10, "thing"] },
};

// Scratch GUI 4.0.4's flyout order. Engine-supported legacy blocks follow
// the classic entries in their category.
const CLASSIC_ORDER = {
  motion: "movesteps turnright turnleft goto gotoxy glideto glidesecstoxy pointindirection pointtowards changexby setx changeyby sety ifonedgebounce setrotationstyle xposition yposition direction",
  looks: "sayforsecs say thinkforsecs think switchbackdropto switchbackdroptoandwait nextbackdrop switchcostumeto nextcostume changesizeby setsizeto changeeffectby seteffectto cleargraphiceffects show hide gotofrontback goforwardbackwardlayers backdropnumbername costumenumbername size",
  sound: "playuntildone play stopallsounds changeeffectby seteffectto cleareffects changevolumeby setvolumeto volume",
  event: "whenflagclicked whenkeypressed whenstageclicked whenthisspriteclicked whenbackdropswitchesto whengreaterthan whenbroadcastreceived broadcast broadcastandwait",
  control: "wait repeat forever if if_else wait_until repeat_until stop create_clone_of start_as_clone delete_this_clone",
  sensing: "touchingobject touchingcolor coloristouchingcolor distanceto askandwait answer keypressed mousedown mousex mousey loudness timer resettimer of current username",
  operator: "add subtract multiply divide random gt lt equals and or not join letter_of length contains mod round mathop",
};
const order = new Map<string, number>(Object.entries(CLASSIC_ORDER).flatMap(([category, names]) =>
  names.split(" ").map((name, index) => [`${category}_${name}`, index] as const),
));

export function flyoutOpcodes(runTarget?: ScratchRunTarget): string[] {
  return paletteOpcodes(runTarget).sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity));
}

// Scratch Blocks' data flyout order, omitting the monitor controls.
const DATA_FLYOUT = [
  { kind: "variable", reporter: "data_variable", operations: ["data_setvariableto", "data_changevariableby"] },
  {
    kind: "list",
    reporter: "data_listcontents",
    operations: [
      "data_addtolist", "data_deleteoflist", "data_deletealloflist", "data_insertatlist", "data_replaceitemoflist",
      "data_itemoflist", "data_itemnumoflist", "data_lengthoflist", "data_listcontainsitem",
    ],
  },
] as const;

export function dataPaletteBlocks(opcodes: readonly string[], data: readonly ScratchData[]): NewBlock[] {
  const blocks: NewBlock[] = [];
  for (const { kind, reporter, operations } of DATA_FLYOUT) {
    const entries = data.filter((entry) => entry.kind === kind).sort((left, right) => left.name.localeCompare(right.name));
    const first = entries[0];
    if (!first) continue;
    if (opcodes.includes(reporter)) {
      for (const entry of entries) blocks.push(paletteBlockSpec(reporter, entry));
    }
    for (const opcode of operations) {
      if (opcodes.includes(opcode)) blocks.push(paletteBlockSpec(opcode, first));
    }
  }
  return blocks;
}

const MENUS: Record<string, Record<string, [opcode: string, value?: string]>> = {
  motion_goto: { TO: ["motion_goto_menu", "_random_"] },
  motion_glideto: { TO: ["motion_glideto_menu", "_random_"] },
  motion_pointtowards: { TOWARDS: ["motion_pointtowards_menu"] },
  control_create_clone_of: { CLONE_OPTION: ["control_create_clone_of_menu"] },
  sensing_touchingobject: { TOUCHINGOBJECTMENU: ["sensing_touchingobjectmenu"] },
  sensing_distanceto: { DISTANCETOMENU: ["sensing_distancetomenu"] },
  sensing_keypressed: { KEY_OPTION: ["sensing_keyoptions"] },
};

/** The flyout and its dropped copy share the same starting fields and shadows. */
export function paletteBlockSpec(opcode: string, data?: ScratchData, widgetSprites?: readonly string[]) {
  const fields: NonNullable<NewBlock["fields"]> = {};
  const inputs: NonNullable<NewBlock["inputs"]> = {};
  const shadows: NonNullable<NewBlock["shadows"]> = {};
  const dataField = data?.kind === "list" ? "LIST" : "VARIABLE";
  for (const arg of blockDefinition(opcode)?.args ?? []) {
    if (!arg.name) continue;
    if (arg.type === "field_dropdown") {
      const choices = widgetSprites && widgetMenuChoices(opcode, widgetSprites);
      const option = (choices ?? arg.options)?.[0];
      if (Array.isArray(option) && typeof option[1] === "string") fields[arg.name] = [option[1], null];
    }
    if (data && arg.name === dataField && (arg.type === "field_variable" || arg.type === "field_variable_getter")) {
      fields[arg.name] = [data.name, data.id];
    }
    const literal = LITERALS[opcode]?.[arg.name];
    if (literal) inputs[arg.name] = [1, [...literal]];
    const menu = MENUS[opcode]?.[arg.name];
    if (menu) {
      const [shadowOpcode, value] = menu;
      const field = blockDefinition(shadowOpcode)?.args[0];
      const shadowChoices = widgetSprites && widgetMenuChoices(shadowOpcode, widgetSprites);
      const first = (shadowChoices ?? field?.options)?.[0];
      if (field?.name && Array.isArray(first) && typeof first[1] === "string") {
        const selected = shadowChoices ? first[1] : value ?? first[1];
        shadows[arg.name] = { opcode: shadowOpcode, fields: { [field.name]: [selected, null] } };
      }
    }
  }
  return { opcode, fields, inputs, shadows };
}
