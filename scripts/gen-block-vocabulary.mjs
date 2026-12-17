#!/usr/bin/env node
/**
 * Generate src/scratch/vocabulary.json — the one table the editor's palette, its
 * noop marks and its block rendering are drawn from (ADR-0006, #33).
 *
 * Three sources, merged here so none can drift silently:
 *   - scratch-blocks at a pinned version: every block type it defines, with its
 *     shape, label and argument spec, including blocks no Scratch palette offers.
 *   - scratch-vm's pen extension, which declares its own blocks rather than
 *     leaving them to scratch-blocks.
 *   - the engine's own dispatch table: which of those it actually runs.
 *
 * Usage:
 *   node scripts/gen-block-vocabulary.mjs \
 *     --engine-python /path/to/.venv/bin/python \
 *     [--tarball scratch-blocks-1.1.6.tgz] [--vm-tarball scratch-vm-4.2.0.tgz] \
 *     [--out src/scratch/vocabulary.json] [--check]
 *
 * The block files are evaluated, not parsed: scratch-blocks declares each block
 * as a function that calls `jsonInit` on `this`, and `control_stop` builds its
 * own fields imperatively, so a text scrape would miss shapes and dropdowns.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

const SCRATCH_BLOCKS = {
  name: "scratch-blocks",
  version: "1.1.6",
  sha256: "79b8bc32143c88c3859dcda809e5de286a28343be5f82d154d933649f6eea258",
};
const SCRATCH_VM = {
  name: "scratch-vm",
  version: "4.2.0",
  sha256: "1c65615f0ccd3a6e8add99e512ede9f4f6fc604a57f93fd1f1e5f351d4378c72",
};

const BLOCK_FILES = [
  "blocks_vertical/control.js",
  "blocks_vertical/data.js",
  "blocks_vertical/event.js",
  "blocks_vertical/looks.js",
  "blocks_vertical/motion.js",
  "blocks_vertical/operators.js",
  "blocks_vertical/procedures.js",
  "blocks_vertical/sensing.js",
  "blocks_vertical/sound.js",
  "blocks_vertical/extensions.js",
  "blocks_common/math.js",
  "blocks_common/note.js",
  "blocks_common/text.js",
  "blocks_common/colour.js",
];

/** The pen extension is the one whose blocks live in scratch-vm, not scratch-blocks. */
const EXTENSIONS = [
  { id: "boost", path: "src/extensions/scratch3_boost/index.js" },
  { id: "ev3", path: "src/extensions/scratch3_ev3/index.js" },
  { id: "gdxfor", path: "src/extensions/scratch3_gdx_for/index.js" },
  { id: "makeymakey", path: "src/extensions/scratch3_makeymakey/index.js" },
  { id: "microbit", path: "src/extensions/scratch3_microbit/index.js" },
  { id: "music", path: "src/extensions/scratch3_music/index.js" },
  { id: "pen", path: "src/extensions/scratch3_pen/index.js" },
  { id: "text2speech", path: "src/extensions/scratch3_text2speech/index.js" },
  { id: "translate", path: "src/extensions/scratch3_translate/index.js" },
  { id: "videoSensing", path: "src/extensions/scratch3_video_sensing/index.js" },
  { id: "wedo2", path: "src/extensions/scratch3_wedo2/index.js" },
];

/** A shape extension, or `output_boolean`, decides a block's silhouette. */
const SHAPE_BY_EXTENSION = {
  shape_hat: "hat",
  shape_end: "cap",
  shape_statement: "stack",
  output_boolean: "boolean",
  output_number: "reporter",
  output_string: "reporter",
};

/** Opcode prefix → the palette colour that draws it. scratch-blocks pluralises three of them. */
const COLOUR_BY_PREFIX = {
  motion: "motion",
  looks: "looks",
  sound: "sounds",
  pen: "pen",
  event: "event",
  control: "control",
  sensing: "sensing",
  operator: "operators",
  data: "data",
  procedures: "more",
  argument: "more",
};

/** A stand-in for every Blockly namespace a definition file touches. Callable, stringifiable, self-extending. */
function namespaceStub() {
  return new Proxy(function () {}, {
    get(target, key) {
      if (typeof key === "symbol") return key === Symbol.toPrimitive ? () => "" : undefined;
      if (key === "then") return undefined; // never look like a promise
      if (!(key in target)) target[key] = namespaceStub();
      return target[key];
    },
    set(target, key, value) {
      target[key] = value;
      return true;
    },
    apply: () => namespaceStub(),
  });
}

const plain = (value) =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? value : null;

/** Load the definition files with stubbed Blockly and return their block records. */
function extractBlocks(packageRoot) {
  const blocks = {};
  globalThis.goog = { provide() {}, require() {}, isDef: () => false };
  globalThis.Blockly = namespaceStub();
  Blockly.Blocks = blocks;
  Blockly.Msg = {};

  const load = (relative) => {
    try {
      new Function(readFileSync(join(packageRoot, relative), "utf8"))();
    } catch (error) {
      throw new Error(`${relative}: ${error.message}`);
    }
  };
  load("core/colours.js");
  load("msg/messages.js");
  for (const file of BLOCK_FILES) load(file);

  const definitions = {};
  for (const [type, definition] of Object.entries(blocks)) {
    if (!definition || typeof definition.init !== "function") continue;
    definitions[type] = runDefinition(type, definition);
  }
  return { definitions, colours: Blockly.Colours, messages: Blockly.Msg };
}

/** Call one block's `init` against a recorder and normalise what it declared. */
function runDefinition(type, definition) {
  const raw = {};
  const imperative = [];
  const recorder = {
    jsonInit(json) {
      Object.assign(raw, json);
    },
    appendDummyInput: () => recorder,
    appendValueInput: () => recorder,
    appendStatementInput: () => recorder,
    appendField(text, name) {
      imperative.push({ text: typeof text === "string" ? text : "", name: typeof name === "string" ? name : null });
      return recorder;
    },
    setCheck: () => recorder,
    setOutput: (value) => ((raw.output = value), recorder),
    setPreviousStatement: (value) => ((raw.previousStatement = value), recorder),
    setNextStatement: (value) => ((raw.nextStatement = value), recorder),
    setColour: (value) => ((raw.colour = value), recorder),
    setStyle: (value) => ((raw.style = value), recorder),
    setCategory: (value) => ((raw.category = value), recorder),
    setTooltip: () => recorder,
    setHelpUrl: () => recorder,
    setInputsInline: () => recorder,
    setOutputShape: () => recorder,
    setShadow: () => recorder,
    setDeletable: () => recorder,
  };
  // A definition that throws has declared nothing: record it rather than lose it.
  let failure = null;
  try {
    definition.init.call(recorder);
  } catch (error) {
    failure = error.message;
  }

  // Every message is kept, empty ones included: a block\u2019s rows are addressed by
  // slot number, so dropping a blank line would shift every row\u2019s arguments.
  const messages = [];
  for (let slot = 0; slot < 10; slot += 1) {
    const message = raw[`message${slot}`];
    messages.push(typeof message === "string" ? message : null);
  }
  // `control_stop` builds its label from appended fields instead of a message.
  if (!messages[0] && imperative.length) {
    messages[0] = imperative.map((field) => (field.name ? "%1" : field.text)).join(" ").replace(/\s+/g, " ").trim();
  }

  const args = [];
  for (let slot = 0; slot < 10; slot += 1) {
    const slotArgs = raw[`args${slot}`];
    if (!Array.isArray(slotArgs)) continue;
    for (const arg of slotArgs) {
      const record = { slot, type: plain(arg.type), name: plain(arg.name) ?? null };
      if (arg.check !== undefined) record.check = Array.isArray(arg.check) ? arg.check.map(plain) : plain(arg.check);
      if (Array.isArray(arg.options)) record.options = arg.options.map((option) => (Array.isArray(option) ? option.map(plain) : plain(option)));
      if (arg.defaultValue !== undefined) record.default = plain(arg.defaultValue);
      if (typeof arg.src === "string") record.icon = true;
      args.push(record);
    }
  }
  for (const field of imperative) {
    if (field.name) args.push({ slot: 0, type: "field_dropdown", name: field.name, breadcrumb: true });
  }

  const extensions = Array.isArray(raw.extensions) ? raw.extensions.map(plain) : [];
  const declaredShape = extensions.map((name) => SHAPE_BY_EXTENSION[name]).find(Boolean);
  // Blockly makes an output connection for null too (an untyped output).
  const shape = declaredShape ?? (raw.output !== undefined ? "reporter" : "stack");

  const prefix = type.includes("_") ? type.slice(0, type.indexOf("_")) : type;
  return {
    type,
    category: COLOUR_BY_PREFIX[prefix] ? prefix : prefix,
    label: messages.join("\n").replace(/\n+$/, ""),
    shape,
    args,
    ...(failure ? { error: failure } : {}),
  };
}

/** The text between the bracket pair opening at `open`, string literals and comments respected. */
function bracketSlice(source, open) {
  let depth = 0;
  let quote = null;
  for (let index = open; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (character === "\\") index += 1;
      else if (character === quote) quote = null;
      continue;
    }
    if (character === "/" && source[index + 1] === "/") {
      index = source.indexOf("\n", index);
      if (index < 0) break;
      continue;
    }
    if (character === "/" && source[index + 1] === "*") {
      index = source.indexOf("*/", index) + 1;
      continue;
    }
    if (character === '"' || character === "'" || character === "`") quote = character;
    else if (character === "[") depth += 1;
    else if (character === "]" && (depth -= 1) === 0) return source.slice(open + 1, index);
  }
  throw new Error("unbalanced brackets");
}

/**
 * Read an extension's `getInfo().blocks` array without running the module.
 *
 * The array is a plain literal once `formatMessage` and the two enums are given
 * values, so the file's own declarations are the source — no second table.
 */
function extractExtensionBlocks(root, extension) {
  const sourceBytes = readFileSync(join(root, "package", extension.path));
  const digest = createHash("sha256").update(sourceBytes).digest("hex");
  const source = sourceBytes.toString("utf8");
  const marker = "blocks: [";
  const at = source.indexOf(marker);
  if (at < 0) throw new Error(`${extension.id}: ${extension.path} declares no blocks array`);
  const arrayText = bracketSlice(source, at + marker.length - 1);
  const scope = new Proxy(
    {
      formatMessage: ({ default: text }) => text,
      BlockType: { COMMAND: "COMMAND", REPORTER: "REPORTER", BOOLEAN: "BOOLEAN", HAT: "HAT", BUTTON: "BUTTON" },
      ArgumentType: new Proxy({}, { get: (_, key) => String(key) }),
    },
    {
      has: () => true,
      get: (target, key) => (typeof key === "symbol" ? undefined : key in target ? target[key] : namespaceStub()),
    },
  );
  // `this` is a stub too: a few extensions default a field from a class constant.
  const declared = new Function("scope", `with (scope) { return [${arrayText}]; }`).call(namespaceStub(), scope);

  const blocks = {};
  for (const block of declared) {
    if (!block || typeof block.opcode !== "string") continue;
    const type = `${extension.id}_${block.opcode}`;
    // Extensions write placeholders as [NAME] and their arguments as an object
    // keyed by name; scratch-blocks writes %N and an ordered array. One form
    // reaches the renderer, so an extension block slots like any other.
    let placeholder = 0;
    const label = String(block.text ?? "").replace(/\[[A-Z0-9_]+\]/g, () => `%${(placeholder += 1)}`);
    const declaredArgs = Array.isArray(block.arguments)
      ? block.arguments.map((arg) => [String(arg.name), arg])
      : Object.entries(block.arguments ?? {});
    const shape =
      block.blockType === "HAT" ? "hat" : block.blockType === "BOOLEAN" ? "boolean" : block.blockType === "REPORTER" ? "reporter" : "stack";
    blocks[type] = {
      type,
      category: extension.id,
      label,
      shape,
      args: declaredArgs.map(([name, arg]) => ({
        slot: 0,
        type: arg.menu ? "input_value" : String(arg.type),
        name,
        ...(arg.menu ? { menu: arg.menu } : {}),
        ...(arg.defaultValue !== undefined ? { default: String(arg.defaultValue) } : {}),
      })),
    };
  }
  return { blocks, digest };
}

function unpackPinned({ name, version, sha256 }, local, root, members = []) {
  const filename = `${name}-${version}.tgz`;
  const url = `https://registry.npmjs.org/${name}/-/${filename}`;
  const bytes = local ? readFileSync(local) : execFileSync(
    "curl", ["-sSL", "--fail", "--max-time", "120", url], { maxBuffer: 64 * 1024 * 1024 },
  );
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
    throw new Error(`SHA-256 mismatch for ${filename}`);
  }
  mkdirSync(root);
  const tarball = join(root, filename);
  writeFileSync(tarball, bytes);
  execFileSync("tar", ["xzf", tarball, "-C", root, ...members]);
}

const WIDGET_INPUT = {
  event_whenkeypressed: "buttons", sensing_keypressed: "buttons",
  event_whenstageclicked: "dart", event_whenthisspriteclicked: "dart",
  sensing_mousedown: "dart", sensing_mousex: "dart", sensing_mousey: "dart",
  sensing_loud: "microphone", sensing_loudness: "microphone",
  sensing_askandwait: "text", sensing_answer: "text",
};

const POINTER_INPUT = {
  motion_goto: ["TO", "motion_goto_menu"],
  motion_glideto: ["TO", "motion_glideto_menu"],
  motion_pointtowards: ["TOWARDS", "motion_pointtowards_menu"],
  sensing_touchingobject: ["TOUCHINGOBJECTMENU", "sensing_touchingobjectmenu"],
  event_whentouchingobject: ["TOUCHINGOBJECTMENU", "sensing_touchingobjectmenu"],
  sensing_distanceto: ["DISTANCETOMENU", "sensing_distancetomenu"],
};

function main() {
  const { values } = parseArgs({
    options: {
      "vm-tarball": { type: "string" },
      check: { type: "boolean" },
      tarball: { type: "string" },
      "engine-python": { type: "string" },
      out: { type: "string", default: "src/scratch/vocabulary.json" },
    },
  });
  if (!values["engine-python"]) throw new Error("--engine-python is required: the engine owns what runs");

  const unpacked = mkdtempSync(join(tmpdir(), "scratch-blocks-"));
  try {
    const blocksRoot = join(unpacked, "blocks");
    const vmRoot = join(unpacked, "vm");
    unpackPinned(SCRATCH_BLOCKS, values.tarball, blocksRoot);
    unpackPinned(SCRATCH_VM, values["vm-tarball"], vmRoot, EXTENSIONS.map(({ path }) => `package/${path}`));
    const { definitions, colours, messages } = extractBlocks(join(blocksRoot, "package"));

    const extensions = {};
    for (const extension of EXTENSIONS) {
      const extracted = extractExtensionBlocks(vmRoot, extension);
      extensions[extension.id] = extracted.digest;
      for (const [type, definition] of Object.entries(extracted.blocks)) {
        if (definitions[type]) throw new Error(`${type} is declared twice: scratch-blocks and ${extension.id}`);
        definitions[type] = definition;
      }
    }

    const engine = JSON.parse(execFileSync(values["engine-python"], ["-m", "pydartsnut_scratch", "--vocabulary"], { encoding: "utf8" }));
    const implemented = new Set(engine.implemented);
    const supported = new Set(engine.supported);

    // Shadow menus are drawn inline in the block that owns them, so a declared
    // shape is not needed: the field value is. Anything else must be declared.
    const synthesized = [];
    for (const opcode of implemented) {
      if (definitions[opcode]) continue;
      if (!opcode.includes("menu") && !opcode.includes("keyoptions")) {
        throw new Error(`the engine runs ${opcode}, which neither scratch-blocks nor an extension declares`);
      }
      synthesized.push(opcode);
      definitions[opcode] = { type: opcode, category: opcode.split("_")[0], label: "", shape: "menu", args: [] };
    }

    const blocks = {};
    for (const type of Object.keys(definitions).sort()) {
      const definition = definitions[type];
      const widgetInput = definition.category === "sound"
        ? type === "sound_playuntildone" ? "audio-wait" : "audio"
        : WIDGET_INPUT[type];
      blocks[type] = {
        category: definition.category,
        label: definition.label || messages[definition.type] || "",
        shape: definition.shape,
        args: definition.args,
        supported: supported.has(type),
        implemented: implemented.has(type),
        ...(widgetInput ? { widgetInput } : {}),
        ...(POINTER_INPUT[type] ? { pointerInput: POINTER_INPUT[type] } : {}),
        ...(Object.values(POINTER_INPUT).some(([, menu]) => type === menu) ? { pointerMenu: true } : {}),
        ...(definition.error ? { error: definition.error } : {}),
      };
    }

    const palette = {};
    for (const name of new Set(Object.values(COLOUR_BY_PREFIX))) {
      const colour = colours[name];
      if (colour && colour.primary) palette[name] = { primary: colour.primary, secondary: colour.secondary, tertiary: colour.tertiary };
    }

    const artifact = {
      provenance: {
        "scratch-blocks": { version: SCRATCH_BLOCKS.version, sha256: SCRATCH_BLOCKS.sha256 },
        "scratch-vm": { tag: `v${SCRATCH_VM.version}`, extensions },
        engine: { version: engine.engine, implemented: implemented.size, supported: supported.size },
        generator: "scripts/gen-block-vocabulary.mjs",
      },
      palette,
      blocks,
    };
    const generated = `${JSON.stringify(artifact, null, 1)}\n`;
    if (values.check) {
      if (generated !== readFileSync(values.out, "utf8")) {
        throw new Error(`${values.out} differs from the pinned inputs. Run gen:vocabulary with the packaged Scratch engine and commit the result.`);
      }
      console.log(`${values.out} is up to date`);
      return;
    }
    mkdirSync(dirname(values.out), { recursive: true });
    writeFileSync(values.out, generated);
    const broken = Object.entries(blocks).filter(([, block]) => block.error).map(([type]) => type);
    console.log(`${values.out}: ${Object.keys(blocks).length} blocks, ${implemented.size} implemented, ${synthesized.length} shadow menus`);
    if (broken.length) console.log(`  no shape recorded: ${broken.sort().join(", ")}`);
  } finally {
    rmSync(unpacked, { recursive: true, force: true });
  }
}

main();
