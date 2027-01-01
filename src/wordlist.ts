// Reads external word lists: .txt files with one term per line, and .csv files with separated values.
import { spawnSync } from "node:child_process";
import { extname, isAbsolute, relative } from "node:path";

export interface ListedTerm {
  term: string;
  line: number;
}

/** Parses a word list. Throws when its content can't be trusted to mean what its author intended. */
export function parseWordList(file: string, content: Uint8Array): ListedTerm[] {
  const type = extname(file).toLowerCase();
  if (type !== ".txt" && type !== ".csv") throw new Error("must be a .txt file (one term per line) or a .csv file");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(content);
  } catch {
    // Decoding it anyway would garble accented letters, and those terms would silently never match.
    throw new Error("isn't saved as UTF-8. Save it again with the encoding set to UTF-8");
  }
  const terms = type === ".csv" ? parseCsv(text) : text.split(/\r\n|\r|\n/).map((term, i) => ({ term, line: i + 1 }));
  return terms.map(({ term, line }) => ({ term: term.trim(), line })).filter(({ term }) => term);
}

/** True when a .txt file looks like it holds separated values, which would be read as one long term per line. */
export const looksLikeCsv = (file: string, terms: ListedTerm[]) =>
  extname(file).toLowerCase() === ".txt" && terms.some(({ term }) => (term.match(/[,;\t]/g) ?? []).length >= 3);

function parseCsv(text: string): ListedTerm[] {
  const unquoted = text.replace(/"(?:[^"]|"")*"/g, "");
  if (unquoted.includes('"')) throw new Error("has a quote that is never closed");
  // Excel uses semicolons wherever the comma is the decimal separator.
  if (unquoted.includes(",") && unquoted.includes(";")) {
    throw new Error('uses both commas and semicolons. Put quotes around values that contain one, like "Acme, Inc."');
  }
  const separator = unquoted.includes(";") ? ";" : ",";
  const terms: ListedTerm[] = [];
  let line = 1;
  let value = "";
  let valueLine = 1;
  let quoted = false;
  const finish = () => {
    terms.push({ term: value, line: valueLine });
    value = "";
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') value += text[i++];
      else if (char === '"') quoted = false;
      else value += char;
    } else if (char === '"') quoted = true;
    else if (char === separator || char === "\n") finish();
    else if (char !== "\r") value += char;
    if (char === "\n") line++;
    if (!value) valueLine = line;
  }
  finish();
  return terms;
}

/** Word lists inside the project that git would commit. */
export function unignoredLists(root: string, paths: string[]): string[] {
  // Inside a git hook, GIT_* variables would point git at another repository.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  return paths.filter((path) => {
    const inside = relative(root, path);
    if (isAbsolute(inside) || inside.startsWith("..")) return false;
    // Exits with 1 when the file isn't ignored, and with 128 outside a repository.
    return spawnSync("git", ["-C", root, "check-ignore", "-q", path], { windowsHide: true, env }).status === 1;
  });
}
