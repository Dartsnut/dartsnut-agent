import { describe, expect, it } from "vitest";

import { toDartCoord } from "./emulatorDartCoord";

/** The engine divides a board coordinate back down: (value - 1800) / 299. */
function board(value: number): number {
  return (value - 1800) / 299;
}

describe("toDartCoord", () => {
  it("maps the corners of the drawn square onto board 0 and 127", () => {
    expect(toDartCoord(38, 38)).toEqual({ x: 1800, y: 1800 });
    expect(toDartCoord(38 + 4 * 127, 38 + 4 * 127)).toEqual({ x: 127 * 299 + 1800, y: 127 * 299 + 1800 });
    expect(board(toDartCoord(38, 38)!.x)).toBe(0);
    expect(board(toDartCoord(38 + 4 * 127, 38 + 4 * 127)!.x)).toBe(127);
  });

  it("puts the centre of the square at board (64, 64)", () => {
    const dart = toDartCoord(38 + 256, 38 + 256);
    expect(board(dart!.x)).toBe(64);
    expect(board(dart!.y)).toBe(64);
  });

  it("sends consecutive board rows through the former Scratch control-band boundary", () => {
    expect(board(toDartCoord(38 + 4 * 3, 38 + 4 * 95)!.y)).toBe(95);
    expect(board(toDartCoord(38 + 4 * 3, 38 + 4 * 96)!.y)).toBe(96);
  });

  it("carries a cell that starts at a fraction of a pixel to the unit it begins in", () => {
    // 38 + 4*10 + 3 is the last pixel of the tenth cell, not the eleventh.
    expect(board(toDartCoord(38 + 43, 38 + 43)!.x)).toBe(10);
    expect(board(toDartCoord(38 + 44, 38 + 44)!.x)).toBe(11);
  });

  it("refuses a click outside the square rather than clamping it", () => {
    expect(toDartCoord(37, 100)).toBeNull();
    expect(toDartCoord(100, 37)).toBeNull();
    expect(toDartCoord(38 + 513, 100)).toBeNull();
    expect(toDartCoord(100, 38 + 513)).toBeNull();
  });

  it("keeps the square's far edge, so the last column is reachable", () => {
    expect(toDartCoord(38 + 512, 38 + 512)).not.toBeNull();
    expect(board(toDartCoord(38 + 512, 38)!.x)).toBe(127);
  });
});
