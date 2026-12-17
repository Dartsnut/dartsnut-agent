import { expect, it } from "vitest";
import { readProject } from "./project";
import { scriptBlockNotice, widgetCanAuthor, widgetMenuChoices } from "./blockRestrictions";

it("distinguishes authored pointer input from independent motion, time and sound waits", () => {
  const target = readProject({ targets: [{ name: "Sprite", blocks: {
    timer: { opcode: "event_whengreaterthan", fields: { WHENGREATERTHANMENU: ["TIMER", null] } },
    loud: { opcode: "event_whengreaterthan", fields: { WHENGREATERTHANMENU: ["LOUDNESS", null] } },
    wait: { opcode: "sound_playuntildone" },
    key: { opcode: "event_whenkeypressed" },
    pointer: { opcode: "motion_goto", inputs: { TO: [1, [10, "_mouse_"]] } },
    random: { opcode: "motion_goto", inputs: { TO: [1, [10, "_random_"]] } },
  } }] }).targets[0];
  const notices = (widget: boolean) => Object.values(target.blocks).map((block) => scriptBlockNotice(target, block, widget)?.label);
  expect(notices(false)).toEqual(Array(6).fill(undefined));
  expect(notices(true)).toEqual([undefined, "no microphone", "silent wait", "no buttons", "no darts", undefined]);
  expect(widgetCanAuthor("motion_goto", [])).toBe(true);
  expect(widgetCanAuthor("motion_glideto", [])).toBe(true);
  expect(widgetMenuChoices("motion_glideto_menu", ["Beacon"])).toEqual([["random position", "_random_"], ["Beacon", "Beacon"]]);
});
