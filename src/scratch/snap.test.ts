import { describe, expect, it } from "vitest";

import { type Connection, SNAP_RADIUS, nearestConnection } from "./snap";

const at = (key: string, x: number, y: number): Connection => ({ key, x, y });

/** Three bars of one stack, 28px tall, abutting: each bar's bottom is the next one's top. */
const stack = [at("after:hat", 100, 100), at("after:move", 100, 128), at("after:turn", 100, 156)];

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
    const pair = [at("after:low", 100, 148), at("after:high", 100, 100)];
    expect(nearestConnection(pair, { x: 100, y: 124 })?.key).toBe("after:high");
  });

  it("has no opinion about an empty workspace", () => {
    expect(nearestConnection([], { x: 0, y: 0 })).toBeNull();
  });
});
