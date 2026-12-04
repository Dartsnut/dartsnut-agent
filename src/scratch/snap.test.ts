import { describe, expect, it } from "vitest";
import { blockDefinition, valueConnectionKind } from "./vocabulary";
import { canConnectValue, type Connection, SNAP_RADIUS, nearestConnection } from "./snap";

/** A row spanning 100…240, the way a bar of one stack does. */
const at = (key: string, y: number, left = 100, right = 240): Connection => ({ key, left, right, y });

/** Three bars of one stack, 28px tall, abutting: each bar's bottom is the next one's top. */
const stack = [at("after:hat", 100), at("after:move", 128), at("after:turn", 156)];

describe("nearestConnection", () => {
  it("takes the connection the dragged corner is closest to", () => {
    expect(nearestConnection(stack, { x: 104, y: 126 })?.key).toBe("after:move");
  });

  it("reaches the top of a stack by pointing at a block's upper half", () => {
    // Just above `move`'s bar: nearer the hat's bottom than move's own, which is
    // the whole reason a drop can land between a hat and its first block.
    expect(nearestConnection(stack, { x: 102, y: 112 })?.key).toBe("after:hat");
  });

  it("splits a bar at its middle: upper half is the connection above it, lower half its own", () => {
    // `move` spans 100…128, so its middle is 114.
    expect(nearestConnection(stack, { x: 100, y: 106 })?.key).toBe("after:hat");
    expect(nearestConnection(stack, { x: 100, y: 122 })?.key).toBe("after:move");
  });

  it("refuses a connection out of reach", () => {
    expect(nearestConnection(stack, { x: 100, y: 400 })).toBeNull();
    expect(nearestConnection(stack, { x: 100, y: 156 + SNAP_RADIUS - 1 })?.key).toBe("after:turn");
    expect(nearestConnection(stack, { x: 100, y: 156 + SNAP_RADIUS + 1 })).toBeNull();
  });

  it("prefers the upper connection when two are the same distance", () => {
    const pair = [at("after:low", 148), at("after:high", 100)];
    expect(nearestConnection(pair, { x: 100, y: 124 })?.key).toBe("after:high");
  });

  it("reaches a row by pointing anywhere across its width", () => {
    // A C block's foot can be wide; its connection is the whole row.
    const wide = [at("after:iff", 180, 418, 624)];
    expect(nearestConnection(wide, { x: 600, y: 182 })?.key).toBe("after:iff");
    expect(nearestConnection(wide, { x: 624 + 48, y: 182 })).toBeNull();
  });

  it("lets a row below beat the last block of a mouth just above it", () => {
    const mouth = [at("after:inner", 172, 434, 524), at("after:iff", 180, 418, 624)];
    expect(nearestConnection(mouth, { x: 448, y: 184 })?.key).toBe("after:iff");
    expect(nearestConnection(mouth, { x: 448, y: 170 })?.key).toBe("after:inner");
  });

  it("has no opinion about an empty workspace", () => {
    expect(nearestConnection([], { x: 0, y: 0 })).toBeNull();
  });
});

describe("value connection compatibility", () => {
  it("accepts only matching Scratch shapes", () => {
    const generic = valueConnectionKind(blockDefinition("operator_lt")!.args[0]);
    const boolean = valueConnectionKind(blockDefinition("control_if")!.args[0]);
    expect(generic).toBe("value");
    expect(boolean).toBe("boolean");
    expect(canConnectValue("reporter", generic!)).toBe(true);
    expect(canConnectValue("boolean", generic!)).toBe(false);
    expect(canConnectValue("reporter", boolean!)).toBe(false);
    expect(canConnectValue("boolean", boolean!)).toBe(true);
  });

  it("chooses the deepest nested slot contained by the pointer", () => {
    const connections: Connection[] = [
      { key: "input:outer:CONDITION", left: 100, right: 260, y: 120, top: 100, bottom: 140, depth: 0, valueKind: "boolean" },
      { key: "input:inner:OPERAND1", left: 110, right: 170, y: 120, top: 110, bottom: 130, depth: 1, valueKind: "value" },
      { key: "input:inner:OPERAND2", left: 180, right: 240, y: 120, top: 110, bottom: 130, depth: 1, valueKind: "value" },
    ];
    expect(nearestConnection(connections, { x: 120, y: 120 })?.key).toBe("input:inner:OPERAND1");
    expect(nearestConnection(connections, { x: 220, y: 120 })?.key).toBe("input:inner:OPERAND2");
  });
});
