type Point = { x: number; y: number };
export type Camera = Point & { zoom: number };
export const MAX_ZOOM = 32;

export function zoomAt(camera: Camera, amount: number, anchor: Point, min: number): Camera {
  const zoom = Math.max(min, Math.min(MAX_ZOOM, camera.zoom * amount));
  if (zoom === camera.zoom) return camera;
  const ratio = zoom / camera.zoom;
  return { zoom, x: anchor.x + (camera.x - anchor.x) * ratio, y: anchor.y + (camera.y - anchor.y) * ratio };
}
