import type { ReactNode } from "react";

import { labelLines, type Segment, statementArgument } from "./blockLabel";
import { fieldText, inputValue, proccodeOf, stackFrom, substack, type ScratchBlock, type ScratchTarget } from "./project";
import { type BlockArgument, type CategoryColour, blockDefinition, categoryColour, isNoop } from "./vocabulary";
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

/** One stack of blocks, head first. */
export function BlockStack({ target, headId }: { target: ScratchTarget; headId: string }) {
  return (
    <div className="sb-stack">
      {stackFrom(target, headId).map((id) => (
        <BlockSurface key={id} opcode={target.blocks[id].opcode} target={target} block={target.blocks[id]} inline={false} />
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
 */
function BlockSurface({
  opcode,
  target,
  block,
  inline,
}: {
  opcode: string;
  target: ScratchTarget | null;
  block: ScratchBlock | null;
  inline: boolean;
}) {
  const definition = blockDefinition(opcode);
  const custom = block ? proccodeOf(block) : "";
  const noop = isNoop(opcode);
  const colour = categoryColour(definition?.category ?? "more");
  const shape = definition?.shape ?? "stack";
  const rows: Segment[][] = definition && !custom ? labelLines(definition) : [[{ kind: "text", text: custom || opcode }]];
  const className = ["sb-block", `sb-block--${shape}`, inline ? "sb-block--inline" : "", noop ? "sb-block--noop" : ""]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={className} style={colourStyle(colour)} title={noop ? NOOP_REASON : undefined} data-opcode={opcode}>
      {rows.map((row, index) => {
        const mouth = statementArgument(row);
        if (mouth) {
          const childId = target && block ? substack(target, block, mouth.name ?? "") : null;
          return (
            <div className="sb-mouth" key={index}>
              {target && childId ? <BlockStack target={target} headId={childId} /> : <div className="sb-mouth__empty" />}
            </div>
          );
        }
        return (
          <div className="sb-row" key={index}>
            {row.map((segment, position) => (
              <SegmentView key={position} segment={segment} target={target} block={block} />
            ))}
            {index === 0 && noop ? <span className="sb-noop">noop</span> : null}
          </div>
        );
      })}
    </div>
  );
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
