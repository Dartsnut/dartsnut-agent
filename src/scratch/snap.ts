/**
 * Where a dragged block connects, chosen the way scratch-blocks chooses it.
 *
 * A connection is a point on the workspace a block's own notch can meet: the
 * bottom-left of a block's bar (a stack continues beneath it) and the top of a
 * statement input's stack (a mouth's first block). The nearest one within reach
 * wins, which is what makes the *top* of a stack reachable at all — pointing at
 * a block's upper half is nearer the connection above it than its own, so a drop
 * opens the gap above the block rather than under it.
 */
import type { BlockShape, ValueConnectionKind } from "./vocabulary";

export interface Connection {
  /** The `data-drop` key the connection was read from. */
  key: string;
  /** The row the connection belongs to, from its left edge to its right. */
  left: number;
  right: number;
  y: number;
  /** Value-slot type; absent for statement and mouth connections. */
  valueKind?: ValueConnectionKind;
}

/** Whether a dragged block shape may occupy a value connection. */
export function canConnectValue(shape: BlockShape, target: ValueConnectionKind): boolean {
  if (shape !== "reporter" && shape !== "boolean") return false;
  return target !== "boolean" || shape === "boolean";
}

export interface Point {
  x: number;
  y: number;
}

/** How far the dragged block's corner may be from a connection and still snap. */
export const SNAP_RADIUS = 48;

/**
 * The connection a drag is closest to, or null when none is within reach.
 *
 * Ties go to the upper connection, then the leftmost, so two stacked bars a
 * hair apart resolve the same way every time.
 */
export function nearestConnection(connections: Connection[], point: Point, radius = SNAP_RADIUS): Connection | null {
  let best: Connection | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const connection of connections) {
    // Distance to the row, not to a corner: a foot can be two hundred pixels
    // wide, and aiming at the middle of it must count as aiming at it.
    const across = point.x < connection.left ? connection.left - point.x : point.x > connection.right ? point.x - connection.right : 0;
    const distance = Math.hypot(across, connection.y - point.y);
    if (distance > radius) continue;
    const better =
      distance < bestDistance - 0.001 ||
      (Math.abs(distance - bestDistance) <= 0.001 &&
        best !== null &&
        (connection.y < best.y || (connection.y === best.y && connection.left < best.left)));
    if (better) {
      best = connection;
      bestDistance = distance;
    }
  }
  return best;
}
