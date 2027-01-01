import { describe, expect, test } from "bun:test";
import { ConfigError } from "../../src/config.ts";
import { TEMPLATE } from "../../src/template.ts";
import { load } from "../helpers.ts";

const warnings = (toml: string, files?: Record<string, string>) => load(toml, files).warnings;
function errors(toml: string): string[] {
  try {
    load(toml);
  } catch (error) {
    if (error instanceof ConfigError) return error.errors;
    throw error;
  }
  return [];
}

describe("warnings", () => {
  const cases: [name: string, toml: string, expected: string][] = [
    ["nothing to hide", "", "nothing is hidden"],
    ["short term", `terms = ["Acme", "qx"]`, "terms, entry 2: only 2 characters"],
    ["three letters, any case", `terms = ["abc"]`, `Use case = "sensitive"`],
    ["short term matched anywhere", `[[rule]]\nterm = "acme"\nboundary = "none"`, `Use boundary = "word"`],
    [
      "duplicate",
      `terms = ["Project Nimbus"]\n[[rule]]\nterms = ["Acme", "project_nimbus"]`,
      "[[rule]] number 1, entry 2: same term as terms, entry 1",
    ],
    ["missing env file", `terms = ["Acme"]\n[secrets]\nenv_files = [".env.prod"]`, `".env.prod" doesn't exist`],
    [
      "many typo terms",
      `terms = [${Array.from({ length: 11 }, (_, i) => `"Customer${String.fromCharCode(97 + i)}"`)}]\n[defaults]\ntypos = 1`,
      "11 terms use typos",
    ],
    ["ordinary word", `terms = ["Strings", "string"]`, "terms, entry 2: an ordinary word in code"],
    ["exponential regex", `[[rule]]\nregex = '(a+)+$'`, "very slow on long text"],
    ["quadratic regex", `[[rule]]\nregex = '[\\w.+-]+@example'`, "very slow on long text"],
  ];
  for (const [name, toml, expected] of cases) {
    test(name, () => {
      const list = warnings(toml);
      expect(list).toHaveLength(1);
      expect(list[0]).toContain(expected);
    });
  }
  test("only .env values", () =>
    expect(warnings(`[secrets]\nenv_files = [".env"]`, { ".env": "KEY=abcdef123456" })[0]).toContain(
      "only .env values",
    ));
  test("a sound config has none", () => {
    expect(
      warnings(
        `terms = ["Acme"]\n[[rule]]\nterm = "ABC"\ncase = "sensitive"\n[secrets]\nenv_files = [".env", ".env.local"]`,
      ),
    ).toEqual([]);
  });
  test("the template's examples have none", () => {
    const toml = TEMPLATE.replace("__PORT__", "40000").replace(
      /^(\s*)# (?="|\[\[rule|terms =|term_files =|case =|label =|regex =)/gm,
      "$1",
    );
    const config = load(toml, { "clients.txt": "Nimbus Ltd", "people.csv": "Jana Testova" });
    expect(config.summary.rules).toBe(7);
    expect(config.warnings).toEqual([]);
  });
});

describe("errors", () => {
  test("all are reported at once", () => {
    const list = errors(
      `images = "maybe"\noops = 1\nterms = ["Acme", "--"]\n[defaults]\ntypos = 9\nplural = "yes"\n[[rule]]\nregex = "("\n[[rule]]\nlabel = "a b"\n[secrets]\nmin_length = 1`,
    );
    for (const part of [
      'unknown option "oops"',
      "images must be",
      "typos in [defaults]",
      "plural in [defaults]",
      "terms, entry 2",
      "number 1: invalid regex",
      "number 2 needs exactly one",
      "label in [[rule]] number 2",
      "min_length",
    ]) {
      expect(list.filter((e) => e.includes(part))).toHaveLength(1);
    }
    expect(list).toHaveLength(9);
  });
  test("long lists are shortened in messages", () => {
    expect(() => load(Array.from({ length: 8 }, (_, i) => `bad${i} = 1`).join("\n"))).toThrow("and 3 more");
  });
});
