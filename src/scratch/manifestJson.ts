import type { ScratchManifest } from "./edit";

const blockOrders = new WeakMap<object, readonly string[]>();
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// JSON.parse materializes numeric properties in index order rather than source order.
// Track the original keys only at target.blocks; everything else stays ordinary JSON.
function parse(source: string, root: "project" | "target"): ScratchManifest {
  const result = JSON.parse(source) as ScratchManifest;
  if (!object(result)) return result;
  const reader = source.matchAll(/"(?:[^"\\]|\\[\s\S])*"|[{}\[\]:,]|[^\s{}\[\]:,]+/g);
  let token = reader.next().value?.[0];
  const next = () => { token = reader.next().value?.[0]; };
  const walk = (value: unknown, kind?: "project" | "targets" | "target" | "blocks") => {
    if (token === "[") {
      next();
      for (let index = 0; token !== "]" as string; index++) {
        walk(kind === "targets" ? (value as unknown[])?.[index] : undefined, kind === "targets" ? "target" : undefined);
        if (token === "," as string) next();
      }
    } else if (token === "{") {
      next();
      const keys = kind === "blocks" ? new Set<string>() : null;
      while (token !== "}" as string) {
        const key: string = kind ? JSON.parse(token!) : "";
        keys?.add(key);
        next(); // colon
        next(); // property value
        const childKind = kind === "project" && key === "targets" ? "targets"
          : kind === "target" && key === "blocks" ? "blocks" : undefined;
        walk(childKind && object(value) ? value[key] : undefined, childKind);
        if (token === "," as string) next();
      }
      if (keys && object(value)) blockOrders.set(value, [...keys]);
    }
    next();
  };
  walk(result, root);
  return result;
}

export function parseTarget(source: string): ScratchManifest {
  return parse(source, "target");
}

export function parseManifest(source: string): ScratchManifest {
  const result = parse(source, "project");
  if (Array.isArray(result?.targets)) result.targets.forEach((value: unknown, index: number) => {
    if (!object(value)) return;
    if (typeof value.dartsnutTargetId !== "string") value.dartsnutTargetId = `original:${index}`;
    if (Array.isArray(value.costumes)) value.costumes.forEach((costume: unknown, i: number) => {
      if (object(costume) && typeof costume.dartsnutCostumeId !== "string") costume.dartsnutCostumeId = `original:${i}`;
    });
  });
  return result;
}

export function stringifyManifest(manifest: ScratchManifest): string {
  return JSON.stringify(manifest, (_, value: unknown) => {
    const order = object(value) && blockOrders.get(value);
    if (!order) return value;
    return new Proxy(value as Record<string, unknown>, {
      ownKeys(blocks) {
        const keys = new Set(Reflect.ownKeys(blocks));
        return [...order.filter((key) => keys.delete(key)), ...keys];
      },
    });
  });
}
