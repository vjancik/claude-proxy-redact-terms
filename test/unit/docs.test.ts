// Runs the examples in docs/config-examples.md, so that they can't promise something the filter doesn't do.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { load } from "../helpers.ts";

const doc = readFileSync(join(import.meta.dir, "../../docs/config-examples.md"), "utf8").replaceAll("\r\n", "\n");

let examples = 0;
for (const section of doc.split(/^(?=###? )/m)) {
  const toml = /^```toml\n(.*?)^```/ms.exec(section)?.[1];
  if (!toml || section.includes("<!-- not tested")) continue;
  const title = section.slice(0, section.indexOf("\n"));
  // Files an example needs are shown as `name`: and a code block.
  const files = Object.fromEntries(
    Array.from(section.matchAll(/^`([^`\n]+)`:\n\n```text\n(.*?)^```/gms), (m) => [m[1]!, m[2]!]),
  );
  const rows = Array.from(section.matchAll(/^\| `(.+?)` +\| `(.+?)` +\|$/gm), (m) => [m[1]!, m[2]!]);
  examples++;
  test(title, () => {
    const config = load(toml, files);
    // The examples for .env files have no terms on purpose.
    expect(config.warnings.filter((w) => !w.includes("only .env values are hidden"))).toEqual([]);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.map(([text]) => [text, config.matcher.redact(text!)])).toEqual(rows);
  });
}
// Guards against a change of layout that would hide the examples from this test.
test("finds the examples", () => expect(examples).toBeGreaterThan(18));

test("the table of contents matches the headings", () => {
  const anchor = (heading: string) =>
    heading
      .toLowerCase()
      .replace(/[^\p{L}\p{N} _-]/gu, "")
      .replaceAll(" ", "-");
  const headings = Array.from(doc.matchAll(/^### (.+)$/gm), (m) => `[${m[1]}](#${anchor(m[1]!)})`);
  expect(Array.from(doc.matchAll(/^- (\[.+?\]\(#.+?\))$/gm), (m) => m[1]!)).toEqual(headings);
});
