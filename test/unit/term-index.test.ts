// The index must find exactly what a plain search for every term finds.
import { expect, test } from "bun:test";
import { Matcher } from "../../src/matcher.ts";
import { randomCase } from "../random-case.ts";

test("finds the same as a plain search, on random terms, options and text", () => {
  let hits = 0;
  for (let seed = 1; seed <= 1000; seed++) {
    const { rules, allow, text } = randomCase(seed);
    let plain: Matcher;
    try {
      plain = new Matcher(rules, allow, false);
    } catch {
      continue; // The term matches the placeholder.
    }
    const expected = plain.find(text);
    hits += expected.length;
    expect({ seed, hits: new Matcher(rules, allow).find(text) }).toEqual({ seed, hits: expected });
  }
  // Guards against a generator that stops producing matches.
  expect(hits).toBeGreaterThan(2000);
});
