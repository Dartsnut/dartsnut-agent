import { Fragment, createContext, type ReactNode, useContext, useState } from "react";

import { blockLayout, proccodeParams, proccodeSegments, type BlockLine, type Segment } from "./blockLabel";
import { blockOutline, HAT_HEIGHT, HAT_WIDTH, MOUTH_INDENT, NOTCH_DEPTH, NOTCH_SPAN, NOTCH_X, TAB_OUTLINE, type BlockEdge } from "./blockShape";
import { fieldText, inputValue, proccodeOf, stackFrom, substack, uncoveredShadow, type ScratchBlock, type ScratchTarget } from "./project";
import type { BlockArgument, CategoryColour } from "./vocabulary";
import { blockDefinition, categoryColour, isNoop, menuLabel, valueConnectionKind } from "./vocabulary";
import { paletteBlockSpec } from "./paletteDefaults";
import { widgetBlockNotice, widgetMenuChoices, widgetOpcodeNotice, type BlockNotice } from "./blockRestrictions";
import type { NewBlock } from "./edit";
import greenFlag from "./media/green-flag.svg";
import repeatArrow from "./media/repeat.svg";
import rotateLeft from "./media/rotate-left.svg";
import rotateRight from "./media/rotate-right.svg";
import "./scratchEditor.css";

const BLOCK_ICONS: Record<string, { src: string; alt: string }> = {
  event_whenflagclicked: { src: greenFlag, alt: "green flag" },
  motion_turnleft: { src: rotateLeft, alt: "counterclockwise" },
  motion_turnright: { src: rotateRight, alt: "clockwise" },
  control_forever: { src: repeatArrow, alt: "" },
  control_repeat: { src: repeatArrow, alt: "" },
  control_repeat_until: { src: repeatArrow, alt: "" },
  control_while: { src: repeatArrow, alt: "" },
};

/** The colour a category is drawn in, and the name its group carries in the palette. */
const CATEGORY_NAMES: Record<string, string> = {
  motion: "Motion",
  looks: "Looks",
  sound: "Sound",
  pen: "Pen",
  event: "Events",
  control: "Control",
  sensing: "Sensing",
  operator: "Operators",
  data: "Variables",
  procedures: "My Blocks",
  argument: "My Blocks",
  more: "More",
};

/** Palette group order: the order a Scratch user looks for a block in. */
export const CATEGORY_ORDER = ["motion", "looks", "sound", "pen", "event", "control", "sensing", "operator", "data", "procedures", "argument"];

export function categoryName(category: string): string {
  return CATEGORY_NAMES[category] ?? category;
}

/**
 * What a block can do to the project while it is being drawn.
 *
 * Threading this through the renderer with props would put it on every layer;
 * the renderer is already a tree of three components deep per block, so it is a
 * context. Absent means a read-only drawing — the palette and the stage have
 * nothing to edit.
 */
export interface BlockEditor {
  setInput(blockId: string, inputName: string, text: string): void;
  setField(blockId: string, fieldName: string, value: string, dataId?: string): void;
  /** Rename a custom block's parameter across its definition, its calls and the reporters that read it. */
  renameParameter(proccode: string, index: number, name: string): void;
  remove(blockId: string): void;
  carried?: ReadonlySet<string>;
  draggedHead?: string;
}

export const EditorContext = createContext<BlockEditor | null>(null);

export const WidgetSpritesContext = createContext<readonly string[] | null>(null);
const NOOP_NOTICE = { label: "noop", reason: "The device skips blocks marked noop. They stay in the project." };

export function scriptBlockNotice(target: ScratchTarget, block: ScratchBlock, widget: boolean): BlockNotice | undefined {
  // A shadow is part of the block that owns it, not executed on its own.
  if (block.shadow) return;
  if (isNoop(block.opcode)) return NOOP_NOTICE;
  if (widget) return widgetOpcodeNotice(block.opcode, blockDefinition(block.opcode)?.category) ?? widgetBlockNotice(target, block);
}

function colourStyle(colour: CategoryColour): React.CSSProperties {
  return {
    "--sb-fill": colour.primary,
    "--sb-secondary": colour.secondary,
    "--sb-edge": colour.tertiary,
    "--sb-hat-width": `${HAT_WIDTH}px`,
    "--sb-hat-height": `${HAT_HEIGHT}px`,
    "--sb-mouth-indent": `${MOUTH_INDENT}px`,
    "--sb-tab-width": `${NOTCH_SPAN}px`,
    "--sb-tab-height": `${NOTCH_DEPTH + 1}px`,
    "--sb-tab-outline": TAB_OUTLINE,
  } as React.CSSProperties;
}

/**
 * One stack of blocks, head first.
 *
 * `activeDrop` is the connection a drag is currently over, so the stack it would
 * attach to can say so.
 */
export function BlockStack({
  target,
  headId,
  activeDrop,
  markerOpcode,
}: {
  target: ScratchTarget;
  headId: string;
  activeDrop?: string | null;
  /** The block a drag is carrying, drawn as the gap it will leave. */
  markerOpcode?: string | null;
}) {
  return (
    <div className="sb-stack">
      {stackFrom(target, headId).map((id) => (
        <Fragment key={id}>
          <BlockSurface
            id={id}
            opcode={target.blocks[id].opcode}
            target={target}
            block={target.blocks[id]}
            inline={false}
            activeDrop={activeDrop}
            markerOpcode={markerOpcode}
          />
          {markerOpcode && activeDrop === `after:${id}` ? <InsertMarker opcode={markerOpcode} target={target} /> : null}
        </Fragment>
      ))}
    </div>
  );
}

/**
 * The gap a drop would open: the dragged block, drawn faintly where it would
 * land. It sits in the layout rather than over it, so the blocks beneath move
 * down by exactly its height — scratch-blocks' insertion marker.
 */
function InsertMarker({ opcode, target }: { opcode: string; target: ScratchTarget | null }) {
  const headId = useContext(EditorContext)?.draggedHead;
  return (
    <div className="sb-marker" aria-hidden="true">
      {target && headId ? (
        <EditorContext.Provider value={null}>
          <BlockStack target={target} headId={headId} />
        </EditorContext.Provider>
      ) : <PaletteBlock opcode={opcode} />}
    </div>
  );
}

/**
 * A block as the editor draws it.
 *
 * The palette and canvas share the silhouette and field rendering. Unknown
 * opcodes still draw in place with a noop mark.
 *
 * A block is drawn as one bar per line. A block with a mouth is not one filled
 * shape with blocks inside it — it is a C: the bars above and below the mouth,
 * joined by a spine down the left, with the workspace showing between them.
 */
function BlockSurface({
  id,
  opcode,
  target,
  block,
  inline,
  activeDrop,
  markerOpcode,
}: {
  id?: string | null;
  opcode: string;
  target: ScratchTarget | null;
  block: ScratchBlock | null;
  inline: boolean;
  activeDrop?: string | null;
  markerOpcode?: string | null;
}) {
  const editor = useContext(EditorContext);
  const definition = blockDefinition(opcode);
  const custom = block ? proccodeOf(block) : "";
  const widgetSprites = useContext(WidgetSpritesContext);
  const notice = id && target && block ? scriptBlockNotice(target, block, widgetSprites !== null)
    : isNoop(opcode) && !block?.shadow ? NOOP_NOTICE : undefined;
  const colour = categoryColour(definition?.category ?? "more");
  const shape = definition?.shape ?? "stack";
  const lines: BlockLine[] = definition && !custom
    ? blockLayout(definition)
    : custom && block
      ? [
          {
            kind: "row",
            segments:
              opcode === "procedures_prototype"
                ? proccodeParams(block.mutation?.argumentnames, custom)
                : proccodeSegments(block.mutation?.argumentids, custom),
          },
        ]
      : [{ kind: "row", segments: [{ kind: "text", text: custom || opcode }] }];
  const cBlock = lines.some((line) => line.kind === "mouth");
  const icon = BLOCK_ICONS[opcode];
  const joined = cBlock || shape === "stack" || shape === "hat" || shape === "cap";
  const headEdge: BlockEdge = shape === "hat" ? { kind: "hat" } : { kind: "notch", x: NOTCH_X };
  const mouthTab = MOUTH_INDENT + NOTCH_X;
  const className = [
    "sb-block",
    `sb-block--${shape}`,
    cBlock ? "sb-block--c" : "",
    inline ? "sb-block--inline" : "",
    block?.shadow ? "sb-block--shadow" : "",
    notice === NOOP_NOTICE ? "sb-block--noop" : "",
    id && editor?.carried?.has(id) ? "sb-block--carried" : "",
  ]
    .filter(Boolean)
    .join(" ");

  let firstRow = true;
  return (
    <div className={className} style={colourStyle(colour)} title={notice?.reason} data-opcode={opcode} data-block-id={id ?? undefined}>
      {lines.map((line, index) => {
        if (line.kind === "mouth") {
          const inputName = line.arg.name ?? "";
          const childId = target && block ? substack(target, block, inputName) : null;
          const drop = id ? `mouth:${id}:${inputName}` : undefined;
          const markerHere = Boolean(markerOpcode && drop && drop === activeDrop);
          return (
            <div className="sb-mouth" key={index} data-drop={drop}>
              {markerHere && markerOpcode ? <InsertMarker opcode={markerOpcode} target={target} /> : null}
              {target && childId ? (
                <BlockStack target={target} headId={childId} activeDrop={activeDrop} markerOpcode={markerOpcode} />
              ) : markerHere ? null : (
                <div className="sb-mouth__empty" />
              )}
            </div>
          );
        }
        const head = firstRow;
        firstRow = false;
        // Reporters, booleans and menus have no notch and no tab: they are pills
        // and hexagons, drawn by their class rather than by a polygon.
        const outline = joined
          ? {
              top: head ? headEdge : ({ kind: "notch", x: cBlock ? mouthTab : NOTCH_X } as BlockEdge),
              bottom: { kind: "flat" } as BlockEdge,
              roundTop: head && shape !== "hat" ? undefined : 0,
              // Inside and outside corners are drawn on their respective sides of the mouth.
              roundBottom: cBlock ? 0 : undefined,
            }
          : null;
        const tabX = cBlock ? mouthTab : shape === "stack" || shape === "hat" ? NOTCH_X : null;
        // Only a block that can hold a `next` accepts a stack beneath it; a
        // reporter's bar is part of its parent's row, not a place to hang one.
        // A C block's connection is under its foot: its rows are the head, the
        // `else` and the mouth, and none of those has a stack hanging off it.
        const drop = joined && id && !cBlock ? `after:${id}` : undefined;
        return (
          <div
            className="sb-bar"
            key={index}
            data-drop={drop}
            data-tab={tabX === null ? undefined : ""}
            style={barStyle(outline, tabX)}
          >
            <span className="sb-bar__face" aria-hidden="true" />
            {line.segments.map((segment, position) => segment.kind === "arg" && segment.arg.icon ? (
              icon ? <img key={position} className="sb-block-icon" {...icon} draggable={false} /> : null
            ) : (
              <SegmentView
                key={position}
                segment={segment}
                target={target}
                block={block}
                blockId={id}
                activeDrop={activeDrop}
              />
            ))}
            {head && notice ? <span className="sb-noop">{notice.label}</span> : null}
            {head && !inline && editor && id ? (
              <button
                type="button"
                className="sb-remove"
                aria-label={`Delete ${opcode}`}
                title="Delete this block"
                onClick={() => editor.remove(id)}
              >
                ×
              </button>
            ) : null}
          </div>
        );
      })}
      {cBlock ? (
        <div
          className="sb-bar sb-bar--foot"
          data-drop={id ? `after:${id}` : undefined}
          data-tab={shape === "cap" ? undefined : ""}
          style={barStyle({ top: { kind: "notch", x: mouthTab }, bottom: { kind: "flat" }, roundTop: 0 }, shape === "cap" ? null : NOTCH_X)}
        >
          <span className="sb-bar__face" aria-hidden="true" />
          {icon ? <img className="sb-block-icon" {...icon} draggable={false} /> : null}
        </div>
      ) : null}
    </div>
  );
}

/** A bar's skin: the silhouette it is clipped to, and where its tab hangs. */
function barStyle(outline: Parameters<typeof blockOutline>[0] | null, tabX: number | null): React.CSSProperties {
  const style: Record<string, string> = {};
  if (outline) style["--sb-outline"] = blockOutline(outline);
  if (tabX !== null) style["--sb-tab-x"] = `${tabX}px`;
  return style as React.CSSProperties;
}

function SegmentView({
  segment,
  target,
  block,
  blockId,
  activeDrop,
}: {
  segment: Segment;
  target: ScratchTarget | null;
  block: ScratchBlock | null;
  blockId?: string | null;
  activeDrop?: string | null;
}) {
  const editor = useContext(EditorContext);
  if (segment.kind === "text") return <span className="sb-text">{segment.text}</span>;
  if (segment.kind === "param") {
    // A definition's parameter is a name, not a slot. Renaming it has to reach
    // every call and every `argument reporter` that reads it, or the script
    // starts reading an argument the definition no longer declares. Adding or
    // removing a parameter stays out of scope: an existing definition is
    // reshaped in Scratch, and a project edited here keeps the shape it had.
    const proccode = block?.mutation?.proccode;
    const locked = "A custom block's parameters are reshaped in Scratch; this editor can rename them, not add or remove them";
    if (!editor || typeof proccode !== "string" || !proccode) {
      return (
        <span className="sb-field sb-field--param" title={locked}>
          {segment.name}
        </span>
      );
    }
    return (
      <InlineValue
        key={`${proccode}:${segment.index}:${segment.name}`}
        text={segment.name}
        placeholder="parameter"
        onCommit={(name) => editor.renameParameter(proccode, segment.index, name.trim())}
      />
    );
  }
  return <ArgView arg={segment.arg} target={target} block={block} blockId={blockId} activeDrop={activeDrop} />;
}

/**
 * The value pill, dropdown or nested reporter an argument draws.
 *
 * A field with options is a `<select>` over exactly the options the generated
 * vocabulary lists, so the editor cannot offer a value the block does not take.
 * A value input is an `<input>` in the slot: typing writes the literal, and a
 * reporter sitting in that slot is replaced, which is what the user sees happen.
 */
function ArgView({
  arg,
  target,
  block,
  blockId,
  activeDrop,
}: {
  arg: BlockArgument;
  target: ScratchTarget | null;
  block: ScratchBlock | null;
  blockId?: string | null;
  activeDrop?: string | null;
}): ReactNode {
  const editor = useContext(EditorContext);
  const widgetSprites = useContext(WidgetSpritesContext);
  if (arg.type.startsWith("field_")) {
    const name = arg.name ?? "";
    const text = block ? fieldText(block, name) : "";
    if (arg.type === "field_variable" || arg.type === "field_variable_getter") {
      const kind = name === "LIST" ? "list" : "variable";
      const entries = target?.data?.filter((entry) => entry.kind === kind);
      const id = block?.fields[name]?.[1];
      const match = typeof id === "string" && id
        ? entries?.find((entry) => entry.id === id)
        : entries?.find((entry) => !entry.isStage && entry.name === text) ?? entries?.find((entry) => entry.name === text);
      const missing = entries !== undefined && !match;
      const label = match?.name ?? (missing ? (text ? `${text} (missing)` : `Missing ${kind}`) : text);
      const warning = missing ? " sb-field--missing" : "";
      if (arg.type === "field_variable" && editor && blockId && entries?.length) {
        return (
          <span className={`sb-field sb-field--menu${warning}`}>
            <select className="sb-field--editable" aria-label={kind === "list" ? "List" : "Variable"} value={match?.id ?? ""} onChange={(event) => {
              const entry = entries.find((candidate) => candidate.id === event.target.value);
              if (entry) editor.setField(blockId, name, entry.name, entry.id);
            }}>
              {missing ? <option value="" disabled>{label}</option> : null}
              {entries.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select>
          </span>
        );
      }
      const menu = arg.type === "field_variable" ? " sb-field--menu" : "";
      return <span className={`sb-field${menu}${warning}`}>{label}</span>;
    }
    const widgetChoices = widgetSprites && block && widgetMenuChoices(block.opcode, widgetSprites);
    const options = widgetChoices || (arg.options ?? []).filter(
      (option): option is (string | null)[] => Array.isArray(option),
    );
    if (editor && block && blockId && options.length) {
      return (
        <span className="sb-field sb-field--menu">
          <select
            className="sb-field--editable"
            value={text}
            aria-label={name}
            onChange={(event) => editor.setField(blockId, name, event.target.value)}
          >
            {options.some((option) => option[1] === text) ? null : (
              <option value={text} disabled={Boolean(widgetChoices)}>{menuLabel(arg.options, text)}</option>
            )}
            {options.map((option, index) => (
              <option key={index} value={String(option[1] ?? option[0] ?? "")}>
                {String(option[0] ?? "")}
              </option>
            ))}
          </select>
        </span>
      );
    }
    return (
      <span className={`sb-field${arg.type === "field_dropdown" ? " sb-field--menu" : ""}`}>
        <span className="sb-field__text">{menuLabel(arg.options, text) || placeholderText(arg)}</span>
      </span>
    );
  }
  const valueKind = valueConnectionKind(arg);
  const booleanSlot = valueKind === "boolean";
  if (target && block) {
    const original = block.inputs[arg.name ?? ""];
    const vacated = editor?.draggedHead !== undefined && (original?.[0] === 2 || original?.[0] === 3) && original[1] === editor.draggedHead;
    const input = vacated ? uncoveredShadow(original) : original;
    const primitive = Array.isArray(input?.[1]) ? input[1] : null;
    const square = primitive?.[0] === 10;
    const value = inputValue(target, input);
    const drop = editor && blockId ? `input:${blockId}:${arg.name ?? ""}` : undefined;
    const active = drop !== undefined && drop === activeDrop;
    const className = `sb-input-drop${active ? " sb-input-drop--active" : ""}`;
    if (value.kind === "block") {
      const inner = target.blocks[value.id];
      return (
        <span className={className} data-drop={drop} data-value-kind={valueKind ?? undefined} data-value-occupied={input?.[0] !== 1 ? "true" : undefined}>
          <BlockSurface id={value.id} opcode={inner.opcode} target={target} block={inner} inline activeDrop={activeDrop} />
        </span>
      );
    }
    if (value.kind === "reporter") {
      return (
        <span className={className} data-drop={drop} data-value-kind={valueKind ?? undefined} data-value-occupied={!vacated ? "true" : undefined}>
          <BlockSurface opcode={value.block.opcode} target={target} block={value.block} inline />
        </span>
      );
    }
    if (booleanSlot || vacated) {
      const slotClass = booleanSlot ? "sb-slot sb-slot--empty sb-slot--boolean"
        : !primitive ? "sb-slot sb-slot--empty" : square ? "sb-slot sb-slot--text" : "sb-slot";
      return (
        <span className={className} data-drop={drop} data-value-kind={valueKind ?? undefined}>
          <span className={slotClass}>{value.kind === "text" ? value.text : null}</span>
        </span>
      );
    }
    if (editor && blockId) {
      return (
        <span className={className} data-drop={drop} data-value-kind={valueKind ?? undefined}>
          <InlineValue
            key={`${blockId}:${arg.name ?? ""}:${value.kind === "text" ? value.text : ""}`}
            text={value.kind === "text" ? value.text : ""}
            placeholder={placeholderText(arg)}
            square={square}
            onCommit={(text) => editor.setInput(blockId, arg.name ?? "", text)}
          />
        </span>
      );
    }
    if (value.kind === "text" || primitive) return <span className={`sb-slot${square ? " sb-slot--text" : ""}`}>{value.kind === "text" ? value.text : ""}</span>;
  }
  return <span className={`sb-slot sb-slot--empty${booleanSlot ? " sb-slot--boolean" : ""}`}>{placeholderText(arg)}</span>;
}

/** A literal in a value slot, typed in place. */
function InlineValue({ text, placeholder, square, onCommit }: { text: string; placeholder: string; square?: boolean; onCommit: (text: string) => void }) {
  const [draft, setDraft] = useState(text);
  return (
    <input
      className={`sb-slot sb-slot--input${square ? " sb-slot--text" : ""}`}
      value={draft}
      placeholder={placeholder}
      size={Math.max(2, Math.min(10, Math.max(draft.length, placeholder.length)))}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={(event) => {
        if (event.currentTarget.value !== text) onCommit(event.currentTarget.value);
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
        if (event.key === "Escape") {
          event.currentTarget.value = text;
          setDraft(text);
        }
        event.currentTarget.blur();
      }}
    />
  );
}

/** What an unfilled argument shows: a menu's first option, or nothing. */
function placeholderText(arg: BlockArgument): string {
  const first = arg.options?.[0];
  if (Array.isArray(first)) return String(first[0] ?? "");
  if (typeof first === "string") return first;
  return "";
}

const PALETTE_TARGET: ScratchTarget = { name: "", isStage: false, blocks: {}, data: null, costumes: [], currentCostume: 0 };

export function PaletteBlock({ opcode, spec = paletteBlockSpec(opcode) }: { opcode: string; spec?: NewBlock }) {
  const { shadows, ...template } = spec;
  const block = { ...template, fields: template.fields ?? {}, inputs: { ...template.inputs }, parent: null, next: null };
  const blocks: ScratchTarget["blocks"] = {};
  for (const [name, shadow] of Object.entries(shadows ?? {})) {
    block.inputs[name] = [1, name];
    blocks[name] = { ...shadow, parent: null, next: null, inputs: {}, shadow: true };
  }
  return <BlockSurface opcode={opcode} target={{ ...PALETTE_TARGET, blocks }} block={block} inline={false} />;
}
