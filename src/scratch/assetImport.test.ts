import { describe, expect, it } from "vitest";
import { bytesToBase64 } from "./assetImport";

describe("bytesToBase64", () => {
  it("preserves arbitrary browser file bytes", () => {
    expect(bytesToBase64(new Uint8Array([0, 255, 1, 128]))).toBe("AP8BgA==");
  });
});
