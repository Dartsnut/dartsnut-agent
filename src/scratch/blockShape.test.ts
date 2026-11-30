import { describe, expect, it } from "vitest";

import { blockOutline, MOUTH_INDENT, NOTCH_DEPTH, NOTCH_RUN, NOTCH_SPAN, NOTCH_X } from "./blockShape";

function points(clipPath: string): string[] {
  return clipPath.replace(/^polygon\(/, "").replace(/\)$/, "").split(", ");
}

describe("a stacked block's outline", () => {
  const shape = points(blockOutline({ top: { kind: "notch", x: NOTCH_X }, bottom: { kind: "flat" } }));

  it("cuts the notch into the top edge, so the block above shows through", () => {
    expect(shape).toContain("12px 0px");
    expect(shape).toContain("17px 4px");
    expect(shape).toContain("27px 4px");
    expect(shape).toContain("32px 0px");
  });

  it("leaves the bottom edge plain: the tab that hangs below it is a separate piece", () => {
    expect(shape).toContain("calc(100% - 3px) 100%");
    expect(shape).toContain("3px 100%");
  });

  it("rounds the corners", () => {
    expect(shape[0]).toBe("0px 3px");
    expect(shape[1]).toBe("3px 0px");
    expect(shape.at(-1)).toBe("0px calc(100% - 3px)");
  });
});

describe("the edges a block does not have", () => {
  it("replaces a hat's top edge and corners with the dome", () => {
    const shape = points(blockOutline({ top: { kind: "hat" }, bottom: { kind: "flat" } }));
    expect(shape[0]).toBe("0px 10px");
    expect(shape).not.toContain("12px 0px");
  });
});

describe("a C-block's pieces", () => {
  it("squares the head's bottom, where the spine continues below it", () => {
    const shape = points(blockOutline({ top: { kind: "notch", x: NOTCH_X }, bottom: { kind: "flat" }, roundBottom: 0 }));
    expect(shape.at(-1)).toBe("0px 100%");
  });

  it("cuts the foot's top edge where the last block's tab lands, not at the block's edge", () => {
    const shape = points(blockOutline({ top: { kind: "notch", x: MOUTH_INDENT + NOTCH_X }, bottom: { kind: "flat" }, roundTop: 0 }));
    expect(shape).toContain(`${MOUTH_INDENT + NOTCH_X}px 0px`);
    expect(shape).toContain(`${MOUTH_INDENT + NOTCH_X + NOTCH_RUN}px ${NOTCH_DEPTH}px`);
    expect(shape[0]).toBe("0px 0px");
  });
});
