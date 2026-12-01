/**
 * A click on the emulator canvas as a dart, in the units the panel reports in.
 *
 * The hardware's coordinate space is 0..127 on each axis scaled by 299 with an
 * offset of 1800; the canvas draws that square at 38,38 with 4 px per unit, so
 * a click has to be divided back down before it is multiplied up. Doing the
 * floor first is what makes the mapping exact rather than off by a unit at
 * every cell boundary.
 */
const BOARD_ORIGIN = 38;
const BOARD_PIXEL = 4;
const DART_COORD_SCALE = 299;
const DART_COORD_OFFSET = 1800;

export function toDartCoord(x: number, y: number): { x: number; y: number } | null {
  if (
    x < BOARD_ORIGIN ||
    x > BOARD_ORIGIN + 128 * BOARD_PIXEL ||
    y < BOARD_ORIGIN ||
    y > BOARD_ORIGIN + 128 * BOARD_PIXEL
  ) {
    return null;
  }
  // The square's far edge is the first pixel of the cell past the board, so it
  // clamps rather than sending a coordinate the hardware has no display pixel
  // for.
  const boardX = Math.min(127, Math.floor((x - BOARD_ORIGIN) / BOARD_PIXEL));
  const boardY = Math.min(127, Math.floor((y - BOARD_ORIGIN) / BOARD_PIXEL));
  return {
    x: boardX * DART_COORD_SCALE + DART_COORD_OFFSET,
    y: boardY * DART_COORD_SCALE + DART_COORD_OFFSET,
  };
}
