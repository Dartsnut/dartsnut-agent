import { describe, expect, it } from "vitest";

import { blockOutline, MOUTH_INDENT, NOTCH_X, TAB_OUTLINE } from "./blockShape";

function points(clipPath: string): string[] {
  return clipPath.replace(/^polygon\(/, "").replace(/\)$/, "").split(", ");
}

describe("a stacked block's outline", () => {
  const shape = points(blockOutline({ top: { kind: "notch", x: NOTCH_X }, bottom: { kind: "flat" } }));

  it("cuts the notch into the top edge, so the block above shows through", () => {
    expect(shape).toContain("8.1px 0px");
    expect(shape).toContain("16.2px 5.4px");
    expect(shape).toContain("24.3px 5.4px");
    expect(shape).toContain("32.4px 0px");
    expect(points(TAB_OUTLINE)).toContain("8.1px 6.4px");
  });

  it("leaves the bottom edge plain: the tab that hangs below it is a separate piece", () => {
    expect(shape).toContain("calc(100% - 2.7px) 100%");
    expect(shape).toContain("2.7px 100%");
  });

  it("rounds the corners", () => {
    expect(shape[0]).toBe("0px 2.7px");
    expect(shape[1]).toBe("0.791px 0.791px");
    expect(shape[2]).toBe("2.7px 0px");
    expect(shape.at(-1)).toBe("0px calc(100% - 2.7px)");
  });
});

describe("the edges a block does not have", () => {
  it("replaces a hat's top edge and corners with the dome", () => {
    const shape = points(blockOutline({ top: { kind: "hat" }, bottom: { kind: "flat" } }));
    expect(shape[0]).toBe("0px 11.138px");
    expect(shape).toContain("calc(var(--sb-hat-w) * 0.5) 0px");
    expect(shape).not.toContain("8.1px 0px");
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
    expect(shape).toContain("27px 5.4px");
    expect(shape[0]).toBe("0px 0px");
  });
});
