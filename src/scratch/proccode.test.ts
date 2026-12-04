import { describe, expect, it } from "vitest";

import { proccodeParams, proccodeSegments } from "./blockLabel";

/** A call's slot: one line, so slot 0, named by the argument id it stands in for. */
const slot = (name: string, type = "input_value") => ({ kind: "arg" as const, arg: { slot: 0, type, name } });

describe("splitting a custom block's proccode", () => {
  it("names each slot by the argument id it stands in for", () => {
    expect(proccodeSegments('["input0"]', "throw %s")).toEqual([
      { kind: "text", text: "throw" },
      slot("input0"),
    ]);
  });

  it("keeps one slot per parameter, in proccode order, with the text between them", () => {
    expect(proccodeSegments('["a","b","c"]', "line from %s %s to %s")).toEqual([
      { kind: "text", text: "line from" },
      slot("a"),
      slot("b"),
      { kind: "text", text: "to" },
      slot("c"),
    ]);
  });

  it("gives a boolean parameter a boolean slot", () => {
    expect(proccodeSegments('["p0","p1"]', "wait %s until %b")).toEqual([
      { kind: "text", text: "wait" },
      slot("p0"),
      { kind: "text", text: "until" },
      slot("p1", "input_boolean"),
    ]);
  });

  it("reads the arrays as the file stores them and as memory holds them", () => {
    expect(proccodeSegments('["input0"]', "%s")).toEqual(proccodeSegments(["input0"], "%s"));
  });

  it("survives a proccode with no parameters, or no proccode at all", () => {
    expect(proccodeSegments('["input0"]', "reset")).toEqual([{ kind: "text", text: "reset" }]);
    expect(proccodeSegments(undefined, "")).toEqual([]);
    // A file whose ids do not parse still draws its label rather than nothing.
    expect(proccodeSegments("not json", "throw %s")).toEqual([
      { kind: "text", text: "throw" },
      slot(""),
    ]);
  });

  it("draws a definition's parameters as their names, not as slots", () => {
    expect(proccodeParams('["speed","lift"]', "glide %s with %s")).toEqual([
      { kind: "text", text: "glide" },
      { kind: "param", name: "speed", index: 0 },
      { kind: "text", text: "with" },
      { kind: "param", name: "lift", index: 1 },
    ]);
  });

  it("draws an unnamed parameter as an empty name rather than dropping the slot", () => {
    expect(proccodeParams('["only"]', "%s %s")).toEqual([
      { kind: "param", name: "only", index: 0 },
      { kind: "param", name: "", index: 1 },
    ]);
  });
});
