import { expect, it } from "vitest";
import { serialize } from "./edit";
import { parseManifest, parseTarget } from "./manifestJson";
import { insertImportedSprite } from "./sprites";

it("keeps numeric hat IDs in authored execution order after artwork edits, import and reopening", () => {
  const first = '{"opcode":"event_whenflagclicked","next":"increment"}';
  const last = '{"opcode":"event_whenflagclicked","next":"reset"}';
  const blocks = '{"10":' + first + ',"2":' + last + '}';
  const project = parseManifest('{"targets":[{"isStage":true,"name":"Stage","blocks":'+blocks+',"costumes":[]}],"extensions":["music"],"future": {"costume":"old.svg"}}');
  (project.targets as {costumes: unknown[]}[])[0].costumes.push({ name: "Day", md5ext: "new.svg" });
  insertImportedSprite(project, parseTarget('{"name":"New Sprite","blocks":'+blocks+',"unrecognized":["keep"]}'));
  const saved = serialize(parseManifest(serialize(project)));
  expect(saved.split(blocks)).toHaveLength(3);
  expect(JSON.parse(saved)).toMatchObject({ extensions: ["music"], future: { costume: "old.svg" }, targets: [{ costumes: [{ md5ext: "new.svg" }] }, { unrecognized: ["keep"] }] });
});
