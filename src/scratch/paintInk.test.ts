import { expect, it } from "vitest";
import { hexFromHsv, hsv } from "./paintInk";
it("keeps the hue of translucent ink and previews neighbouring hues correctly", () => {
  expect(hsv("#ff008080")).toEqual([330, 100, 100]);
  expect(hexFromHsv([300, 100, 100])).toBe("#ff00ff");
  expect(hexFromHsv([180, 0, 40])).toBe("#666666");
});
