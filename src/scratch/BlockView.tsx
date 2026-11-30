import type { ReactNode } from "react";

import { blockLayout, type BlockLine, type Segment } from "./blockLabel";
import { blockOutline, MOUTH_INDENT, NOTCH_X, type BlockEdge } from "./blockShape";
import { fieldText, inputValue, proccodeOf, stackFrom, substack, type ScratchBlock, type ScratchTarget } from "./project";
import type { BlockArgument, CategoryColour } from "./vocabulary";
import { blockDefinition, categoryColour, isNoop } from "./vocabulary";
import "./scratchEditor.css";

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

export const NOOP_REASON = "The device does not run this block. It stays in your project and does nothing when the project runs.";

function colourStyle(colour: CategoryColour): React.CSSProperties {
  return { "--sb-fill": colour.primary, "--sb-edge": colour.secondary } as React.CSSProperties;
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
}: {
  target: ScratchTarget;
  headId: string;
  activeDrop?: string | null;
}) {
  return (
    <div className="sb-stack">
      {stackFrom(target, headId).map((id) => (
        <BlockSurface
          key={id}
          id={id}
          opcode={target.blocks[id].opcode}
          target={target}
          block={target.blocks[id]}
          inline={false}
          activeDrop={activeDrop}
        />
      ))}
    </div>
  );
}

/**
 * A block as the editor draws it.
 *
 * The palette and the canvas share this: a palette entry has no project block,
 * so its fields and inputs render empty, which is the honest picture of a block
 * that has not been filled in. An opcode the vocabulary has never heard of is
 * still drawn, marked, so a ported script keeps its shape.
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
}: {
  id?: string | null;
  opcode: string;
  target: ScratchTarget | null;
  block: ScratchBlock | null;
  inline: boolean;
  activeDrop?: string | null;
}) {
  const definition = blockDefinition(opcode);
  const custom = block ? proccodeOf(block) : "";
  const noop = isNoop(opcode);
  const colour = categoryColour(definition?.category ?? "more");
  const shape = definition?.shape ?? "stack";
  const lines: BlockLine[] =
    definition && !custom ? blockLayout(definition) : [{ kind: "row", segments: [{ kind: "text", text: custom || opcode }] }];
  const cBlock = lines.some((line) => line.kind === "mouth");
  const joined = cBlock || shape === "stack" || shape === "hat" || shape === "cap";
  const headEdge: BlockEdge = shape === "hat" ? { kind: "hat" } : { kind: "notch", x: NOTCH_X };
  const mouthTab = MOUTH_INDENT + NOTCH_X;
  const className = [
    "sb-block",
    `sb-block--${shape}`,
    cBlock ? "sb-block--c" : "",
    inline ? "sb-block--inline" : "",
    noop ? "sb-block--noop" : "",
  ]
    .filter(Boolean)
    .join(" ");

  let firstRow = true;
  return (
    <div className={className} style={colourStyle(colour)} title={noop ? NOOP_REASON : undefined} data-opcode={opcode}>
      {lines.map((line, index) => {
        if (line.kind === "mouth") {
          const inputName = line.arg.name ?? "";
          const childId = target && block ? substack(target, block, inputName) : null;
          const drop = id ? `mouth:${id}:${inputName}` : undefined;
          return (
            <div
              className={`sb-mouth${drop && drop === activeDrop ? " sb-drop--active" : ""}`}
              key={index}
              data-drop={drop}
            >
              {target && childId ? (
                <BlockStack target={target} headId={childId} activeDrop={activeDrop} />
              ) : (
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
              roundBottom: cBlock ? 0 : undefined,
            }
          : null;
        const tabX = cBlock ? mouthTab : shape === "stack" || shape === "hat" ? NOTCH_X : null;
        // Only a block that can hold a `next` accepts a stack beneath it; a
        // reporter's bar is part of its parent's row, not a place to hang one.
        const drop = joined && id ? `after:${id}` : undefined;
        return (
          <div
            className={`sb-bar${drop && drop === activeDrop ? " sb-drop--active" : ""}`}
            key={index}
            data-drop={drop}
            data-tab={tabX === null ? undefined : ""}
            style={barStyle(outline, tabX)}
          >
            {line.segments.map((segment, position) => (
              <SegmentView key={position} segment={segment} target={target} block={block} />
            ))}
            {head && noop ? <span className="sb-noop">noop</span> : null}
          </div>
        );
      })}
      {cBlock ? (
        <div
          className="sb-bar sb-bar--foot"
          data-tab=""
          style={barStyle({ top: { kind: "notch", x: mouthTab }, bottom: { kind: "flat" }, roundTop: 0 }, NOTCH_X)}
        />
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

function SegmentView({ segment, target, block }: { segment: Segment; target: ScratchTarget | null; block: ScratchBlock | null }) {
  if (segment.kind === "text") return <span className="sb-text">{segment.text}</span>;
  return <ArgView arg={segment.arg} target={target} block={block} />;
}

/** The value pill, dropdown or nested reporter an argument draws. */
function ArgView({ arg, target, block }: { arg: BlockArgument; target: ScratchTarget | null; block: ScratchBlock | null }): ReactNode {
  if (arg.icon) return null;
  if (arg.type.startsWith("field_")) {
    const text = block ? fieldText(block, arg.name ?? "") : "";
    return (
      <span className={`sb-field${arg.type === "field_dropdown" ? " sb-field--menu" : ""}`}>
        <span className="sb-field__text">{text || placeholderText(arg)}</span>
      </span>
    );
  }
  if (target && block) {
    const value = inputValue(target, block, arg.name ?? "");
    if (value.kind === "block") {
      const inner = target.blocks[value.id];
      return <BlockSurface opcode={inner.opcode} target={target} block={inner} inline />;
    }
    if (value.kind === "text") return <span className="sb-slot">{value.text}</span>;
  }
  return <span className="sb-slot sb-slot--empty">{placeholderText(arg)}</span>;
}

/** What an unfilled argument shows: a menu's first option, or nothing. */
function placeholderText(arg: BlockArgument): string {
  const first = arg.options?.[0];
  if (Array.isArray(first)) return String(first[0] ?? "");
  if (typeof first === "string") return first;
  return "";
}

/** A palette entry: real shape, real label, nothing filled in. */
export function PaletteBlock({ opcode }: { opcode: string }) {
  return <BlockSurface opcode={opcode} target={null} block={null} inline={false} />;
}
