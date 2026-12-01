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
  /** Bounds and nesting depth for value slots, used to prefer the deepest hit. */
  top?: number;
  bottom?: number;
  depth?: number;
}

/** Whether a dragged block shape may occupy a value connection. */
export function canConnectValue(shape: BlockShape, target: ValueConnectionKind): boolean {
  return shape === (target === "boolean" ? "boolean" : "reporter");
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
 * A value slot may contain another reporter, so its outer connection's box can
 * contain several inner connections. Scratch chooses the innermost slot under
 * the pointer before measuring distance; otherwise the outer reporter wins by
 * its larger box and nested editing is impossible.
 */
export function nearestConnection(connections: Connection[], point: Point, radius = SNAP_RADIUS): Connection | null {
  const contained = connections.filter(
    (connection) =>
      connection.valueKind !== undefined &&
      connection.top !== undefined &&
      connection.bottom !== undefined &&
      point.x >= connection.left &&
      point.x <= connection.right &&
      point.y >= connection.top &&
      point.y <= connection.bottom,
  );
  const deepest = contained.length ? Math.max(...contained.map((connection) => connection.depth ?? 0)) : -1;
  const candidates = deepest >= 0 ? contained.filter((connection) => (connection.depth ?? 0) === deepest) : connections;
  let best: Connection | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const connection of candidates) {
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
