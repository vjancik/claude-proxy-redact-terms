import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigSource } from "../../src/config.ts";
import { parseWordList } from "../../src/wordlist.ts";
import { load, project, redact } from "../helpers.ts";

const parse = (file: string, text: string) => parseWordList(file, Buffer.from(text)).map((t) => t.term);

describe("formats", () => {
  test(".txt has one term per line, commas included", () => {
    expect(parse("a.txt", "\ufeffAcme, Inc.\r\n\n  Project Nimbus  \nJančík")).toEqual([
      "Acme, Inc.",
      "Project Nimbus",
      "Jančík",
    ]);
  });
  test(".csv separates by comma and line, and respects quotes", () => {
    expect(parse("a.CSV", 'Acme,"Nimbus, Inc.", "say ""hi"""\r\nIris,,\n')).toEqual([
      "Acme",
      "Nimbus, Inc.",
      'say "hi"',
      "Iris",
    ]);
  });
  test(".csv from Excel with semicolons", () =>
    expect(parse("a.csv", 'Acme;"Nimbus, Inc.";Iris')).toEqual(["Acme", "Nimbus, Inc.", "Iris"]));
  test("line numbers", () => {
    expect(parseWordList("a.csv", Buffer.from('a,b\n"c\nc",d\n\ne')).map((t) => t.line)).toEqual([1, 1, 2, 3, 5]);
    expect(parseWordList("a.txt", Buffer.from("a\r\n\r\nb")).map((t) => t.line)).toEqual([1, 3]);
  });
  const bad: [string, string, Buffer, string][] = [
    ["mixed separators", "a.csv", Buffer.from("Acme, Inc.;Nimbus"), "both commas and semicolons"],
    ["unclosed quote", "a.csv", Buffer.from('"Acme,Nimbus'), "never closed"],
    ["Windows encoding", "a.txt", Buffer.from("Jan\xe8\xedk", "latin1"), "UTF-8"],
    ["UTF-16", "a.txt", Buffer.from("\ufeffAcme", "utf16le"), "UTF-8"],
    ["other extension", "a.xlsx", Buffer.from("Acme"), ".txt"],
  ];
  for (const [name, file, content, message] of bad)
    test(name, () => expect(() => parseWordList(file, content)).toThrow(message));
});

describe("in the config", () => {
  test("global lists use the defaults, rule lists their own options and label", () => {
    const toml = `term_files = ["a.txt"]\n[[rule]]\nterm_files = ["b.csv"]\ncase = "sensitive"\nlabel = "PERSON"`;
    const files = { "a.txt": "Project Nimbus\nAcme", "b.csv": "Iris,Novák" };
    expect(redact(toml, "project_nimbus ACMES Iris iris Novak", files)).toBe(
      "[REDACTED] [REDACTED] [REDACTED:PERSON] iris [REDACTED:PERSON]",
    );
    expect(load(toml, files).summary.lists).toEqual([
      { file: "a.txt", terms: 2 },
      { file: "b.csv", terms: 2 },
    ]);
  });
  test("a missing or unreadable list is an error", () => {
    expect(() => load(`term_files = ["a.txt"]`)).toThrow(`"a.txt" doesn't exist`);
    expect(() => load(`[[rule]]\nterm_files = ["a.csv"]`, { "a.csv": "a;b,c" })).toThrow("a.csv uses both");
  });
  test("problems are grouped with line numbers and never quote a term", () => {
    const { warnings } = load(`term_files = ["a.txt"]`, { "a.txt": "qx\nAcme\n--\nzz\nString\nAcme\n" });
    expect(warnings).toEqual([
      "a.txt: 2 term(s) are very short, so they may hide unrelated text (lines 1, 4)",
      "a.txt: 1 term(s) have no letters or digits and are ignored (line 3)",
      "a.txt: 1 term(s) are ordinary words in code, so Claude will see gaps all over (line 5)",
    ]);
    expect(() => load(`[[rule]]\nterm_files = ["a.txt"]\ntypos = 1`, { "a.txt": "Iris\nAcme Corp\nZoe" })).toThrow(
      "2 term(s) can't be used: typos = 1 needs a term of at least 5 characters (lines 1, 3)",
    );
  });
  test("separated values in a .txt file, and empty lists, cause a warning", () => {
    expect(load(`term_files = ["a.txt"]`, { "a.txt": "Acme,Nimbus,Irisx,Novak" }).warnings[0]).toContain(
      "Rename it to .csv",
    );
    expect(load(`terms = ["Acme"]\nterm_files = ["a.txt"]`, { "a.txt": "\n" }).warnings).toEqual([
      "a.txt: contains no terms",
    ]);
  });
  test("too many typo terms is an error", () => {
    const list = Array.from({ length: 501 }, (_, i) => `Customer${i}`).join("\n");
    expect(() => load(`term_files = ["a.txt"]\n[defaults]\ntypos = 1`, { "a.txt": list })).toThrow(
      "501 terms use typos",
    );
  });
  test("changes to a list apply without a restart", () => {
    const root = project(`term_files = ["a.txt"]`, { "a.txt": "Acme" });
    const source = new ConfigSource(root);
    expect(source.load().matcher.redact("Acme Nimbus")).toBe("[REDACTED] Nimbus");
    expect(source.load()).toBe(source.load());
    writeFileSync(join(root, "a.txt"), "Nimbus");
    expect(source.load().matcher.redact("Acme Nimbus")).toBe("Acme [REDACTED]");
  });
});
