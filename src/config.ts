// Loads claude-filter.toml. Validation is strict: a misspelt option must never silently weaken a rule.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Matcher, type MatchOptions, type RuleSpec } from "./matcher.ts";

export const CONFIG_FILE = "claude-filter.toml";

/** Everything wrong with the config. Messages name the place of a problem but never quote a term. */
export class ConfigError extends Error {
  constructor(readonly errors: string[]) {
    const shown = errors.slice(0, 5).map((e) => `- ${e}`);
    if (errors.length > 5) shown.push(`- and ${errors.length - 5} more (run "claude-filter check")`);
    super(
      errors.length === 1
        ? `${CONFIG_FILE}: ${errors[0]}`
        : `${CONFIG_FILE} has ${errors.length} errors:\n${shown.join("\n")}`,
    );
  }
}

export interface Config {
  port: number;
  upstream: string;
  images: "block" | "allow";
  matcher: Matcher;
  /** Problems that don't stop the filter from working. */
  warnings: string[];
  /** What was loaded, without revealing any values. */
  summary: { rules: number; secrets: string[]; skippedSecrets: string[]; missingEnvFiles: string[] };
}

type Table = Record<string, unknown>;

const DEFAULTS: MatchOptions = {
  case: "insensitive",
  accents: "ignore",
  separators: "flexible",
  boundary: "word",
  plural: true,
  suffixes: [],
  typos: 0,
  encoded: false,
};

const fail = (message: string): never => {
  throw new ConfigError([message]);
};

/** Runs every check, then reports all failures together. */
function all(...checks: (() => unknown)[]) {
  const errors: string[] = [];
  for (const check of checks) {
    try {
      check();
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      errors.push(...error.errors);
    }
  }
  if (errors.length) throw new ConfigError(errors);
}

const isTable = (v: unknown): v is Table => typeof v === "object" && v !== null && !Array.isArray(v);

function checkKeys(table: Table, allowed: string[], where: string) {
  const unknown = Object.keys(table).filter((key) => !allowed.includes(key));
  all(...unknown.map((key) => () => fail(`unknown option "${key}" in ${where} (expected: ${allowed.join(", ")})`)));
}

function strings(value: unknown, name: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string" || !v.trim())) {
    return fail(`${name} must be a list of non-empty strings`);
  }
  return value as string[];
}

function oneOf<T extends string>(value: unknown, options: readonly T[], name: string): T {
  return options.includes(value as T) ? (value as T) : fail(`${name} must be one of: ${options.join(", ")}`);
}

const OPTION_KEYS = Object.keys(DEFAULTS);

function matchOptions(table: Table, base: MatchOptions, where: string): MatchOptions {
  const o: Table = { ...base };
  for (const key of OPTION_KEYS) if (table[key] !== undefined) o[key] = table[key];
  all(
    () => oneOf(o.case, ["insensitive", "sensitive"], `case in ${where}`),
    () => oneOf(o.accents, ["ignore", "exact"], `accents in ${where}`),
    () => oneOf(o.separators, ["flexible", "exact"], `separators in ${where}`),
    () => oneOf(o.boundary, ["word", "none"], `boundary in ${where}`),
    () => typeof o.plural === "boolean" || fail(`plural in ${where} must be true or false`),
    () => typeof o.encoded === "boolean" || fail(`encoded in ${where} must be true or false`),
    () => [0, 1, 2].includes(o.typos as number) || fail(`typos in ${where} must be 0, 1 or 2`),
    () => strings(o.suffixes, `suffixes in ${where}`),
  );
  return o as unknown as MatchOptions;
}

/** Parses .env syntax, including quoted values that span lines. */
export function parseEnv(text: string): [key: string, value: string][] {
  const line = /^[ \t]*(?:export[ \t]+)?([\w.-]+)[ \t]*=[ \t]*(?:"((?:\\.|[^"\\])*)"|'([^']*)'|`([^`]*)`|([^\r\n]*))/gm;
  return Array.from(text.matchAll(line), (m) => {
    if (m[2] !== undefined) {
      const value = m[2].replace(/\\([nrt"\\$])/g, (_, c: string) => ({ n: "\n", r: "\r", t: "\t" })[c] ?? c);
      return [m[1]!, value];
    }
    return [m[1]!, m[3] ?? m[4] ?? m[5]!.replace(/(^|\s)#.*$/, "").trim()];
  });
}

const HARMLESS = new Set(
  (
    "true false null none undefined production development staging testing localhost 127.0.0.1 0.0.0.0 " +
    "enabled disabled default postgres debug verbose warning info error"
  ).split(" "),
);

/** The strings to hide for one .env value; empty when the value is clearly not a secret. */
function secretValues(value: string, minLength: number): string[] {
  if (value.length < minLength || HARMLESS.has(value.toLowerCase())) return [];
  const values = [value];
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) && URL.canParse(value)) {
    const url = new URL(value);
    const plain = !url.username && !url.password && !url.search;
    if (plain && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return [];
    // The password must also be hidden when it appears outside its connection URL.
    if (url.password) {
      values.push(url.password);
      try {
        values.push(decodeURIComponent(url.password));
      } catch {
        // Not valid percent-encoding: the raw password above is enough.
      }
    }
  }
  if (value.includes("\n"))
    values.push(...value.split(/\r?\n/).filter((l) => l.length >= 16 && !l.startsWith("-----")));
  return [...new Set(values)].filter((v) => v.length >= Math.min(minLength, 4) && !HARMLESS.has(v.toLowerCase()));
}

const MANY_TERMS = 2000;
const MANY_TYPO_TERMS = 10;
// Usually absent, so their absence isn't worth a warning.
const OPTIONAL_ENV_FILES = [".env", ".env.local"];

/** True when a regex slows down sharply on long text, which would stall every request. */
function isSlow(regex: RegExp): boolean {
  // Sizes grow in small steps and stop at the first slow one, so that this check stays quick itself.
  for (const size of [10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 500, 2000, 8000, 32000]) {
    for (const unit of ["a", "1", " ", "a1", "a.", "a-"]) {
      const text = unit.repeat(size / unit.length) + "\u0001";
      const slow = () => {
        const start = performance.now();
        text.replace(regex, "");
        return performance.now() - start > 15;
      };
      // Measured twice, so that a passing system hiccup doesn't cause a warning.
      if (slow() && slow()) return true;
    }
  }
  return false;
}

function parse(text: string): Table {
  let raw: unknown;
  try {
    raw = Bun.TOML.parse(text);
  } catch {
    // The parser's message can quote the offending line, which may hold a sensitive term.
    return fail("not valid TOML (check quotes, commas and brackets)");
  }
  return isTable(raw) ? raw : fail("not valid TOML");
}

function parsePort(raw: Table): number {
  const port = raw.port as number;
  return Number.isInteger(port) && port >= 1024 && port <= 65535
    ? port
    : fail("port must be a number from 1024 to 65535");
}

/** Reads only the port, so that the proxy can start and report any other problem itself. */
export function readPort(root: string): number {
  const text = read(join(root, CONFIG_FILE));
  return text === null ? fail(`not found in ${root}`) : parsePort(parse(text));
}

function build(text: string, readEnv: (file: string) => string | null): Config {
  const raw = parse(text);
  const errors: string[] = [];
  const warnings: string[] = [];
  /** Collects the errors of one part of the file, so that the other parts are still checked. */
  const attempt = <T>(read: () => T, fallback: T): T => {
    try {
      return read();
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      errors.push(...error.errors);
      return fallback;
    }
  };
  const table = (name: string, keys: string[]): Table =>
    attempt(() => {
      const value = raw[name] ?? {};
      if (!isTable(value)) return fail(`[${name}] must be a table`);
      attempt(() => checkKeys(value, keys, `[${name}]`), undefined);
      return value;
    }, {});

  attempt(
    () =>
      checkKeys(raw, ["port", "upstream", "images", "terms", "allow", "defaults", "rule", "secrets"], "the top level"),
    undefined,
  );
  const port = attempt(() => parsePort(raw), 0);
  const upstream = attempt(() => {
    const value = raw.upstream ?? "https://api.anthropic.com";
    return typeof value === "string" && /^https?:\/\//.test(value) && URL.canParse(value)
      ? value
      : fail("upstream must be an http(s) URL");
  }, "");
  const images = attempt<Config["images"]>(() => oneOf(raw.images ?? "block", ["block", "allow"], "images"), "block");
  const defaultsTable = table("defaults", OPTION_KEYS);
  const defaults = attempt(() => matchOptions(defaultsTable, DEFAULTS, "[defaults]"), DEFAULTS);

  const specs: RuleSpec[] = [];
  const seen = new Map<string, string>();
  const regexes: [where: string, regex: RegExp][] = [];
  /** Compiles each rule on its own first, so that errors can name it without quoting the term. */
  const add = (spec: RuleSpec, where: string, target = specs) => {
    try {
      new Matcher([spec]);
      target.push(spec);
      return true;
    } catch (error) {
      errors.push(`${where}: ${error instanceof SyntaxError ? "invalid regex" : (error as Error).message}`);
      return false;
    }
  };
  const addTerm = (term: string, options: MatchOptions, label: string | undefined, where: string) => {
    if (!add({ kind: "term", term, options, label }, where)) return;
    const key = term
      .toLowerCase()
      .split(/[\s_-]+/)
      .join("");
    const earlier = seen.get(key);
    if (earlier) warnings.push(`${where}: same term as ${earlier}`);
    else seen.set(key, where);
    const { length } = key;
    const anywhere = options.boundary === "none" && length <= 4;
    if (anywhere || length <= 2 || (length === 3 && options.case === "insensitive")) {
      const fix = anywhere
        ? 'Use boundary = "word" or a longer term'
        : length === 3
          ? 'Use case = "sensitive" or a longer term'
          : "Use a longer term";
      warnings.push(
        `${where}: only ${length} character${length === 1 ? "" : "s"}, so it may hide unrelated text. ${fix}`,
      );
    }
  };

  attempt(() => strings(raw.terms, "terms"), []).forEach((term, i) =>
    addTerm(term, defaults, undefined, `terms, entry ${i + 1}`),
  );

  const rules = attempt(
    () => (Array.isArray(raw.rule ?? []) ? ((raw.rule ?? []) as unknown[]) : fail("rules must be written as [[rule]]")),
    [],
  );
  rules.forEach((rule, i) => {
    const where = `[[rule]] number ${i + 1}`;
    attempt(() => {
      if (!isTable(rule)) return fail(`${where} must be a table`);
      const { term, terms, regex } = rule;
      const label = rule.label as string | undefined;
      const isRegex = regex !== undefined;
      all(
        () => checkKeys(rule, isRegex ? ["regex", "label", "case"] : ["term", "terms", "label", ...OPTION_KEYS], where),
        () =>
          [term, terms, regex].filter((v) => v !== undefined).length === 1 ||
          fail(`${where} needs exactly one of: term, terms, regex`),
        () =>
          label === undefined ||
          (typeof label === "string" && /^[A-Za-z0-9_.-]+$/.test(label)) ||
          fail(`label in ${where} may only contain letters, digits, "_", "." and "-"`),
      );
      if (isRegex) {
        if (typeof regex !== "string" || !regex) return fail(`regex in ${where} must be a non-empty string`);
        const caseSensitive =
          oneOf(rule.case ?? defaults.case, ["insensitive", "sensitive"], `case in ${where}`) === "sensitive";
        if (add({ kind: "regex", source: regex, caseSensitive, label }, where)) {
          regexes.push([where, new RegExp(regex, caseSensitive ? "gu" : "giu")]);
        }
        return;
      }
      const options = matchOptions(rule, defaults, where);
      const list = strings(term !== undefined ? [term] : terms, `terms in ${where}`);
      list.forEach((t, n) => addTerm(t, options, label, list.length > 1 ? `${where}, entry ${n + 1}` : where));
    }, undefined);
  });
  const listed = specs.length;

  const summary: Config["summary"] = { rules: listed, secrets: [], skippedSecrets: [], missingEnvFiles: [] };
  const secrets = table("secrets", ["env_files", "min_length", "ignore_keys"]);
  const minLength = attempt(() => {
    const value = secrets.min_length ?? 6;
    return Number.isInteger(value) && (value as number) >= 4
      ? (value as number)
      : fail("min_length in [secrets] must be at least 4");
  }, 6);
  const ignored = attempt(() => strings(secrets.ignore_keys, "ignore_keys in [secrets]"), []);
  for (const file of attempt(() => strings(secrets.env_files, "env_files in [secrets]"), [])) {
    const content = readEnv(file);
    if (content === null) {
      summary.missingEnvFiles.push(file);
      if (!OPTIONAL_ENV_FILES.includes(file))
        warnings.push(`env_files in [secrets]: "${file}" doesn't exist, so nothing from it is hidden`);
      continue;
    }
    for (const [key, value] of parseEnv(content)) {
      const values = ignored.includes(key) ? [] : secretValues(value, minLength);
      if (!values.length) {
        if (value) summary.skippedSecrets.push(key);
        continue;
      }
      summary.secrets.push(key);
      const options: MatchOptions = {
        case: "sensitive",
        accents: "exact",
        separators: "exact",
        boundary: "none",
        plural: false,
        suffixes: [],
        typos: 0,
        encoded: true,
      };
      const label = key.replace(/[^A-Za-z0-9_.-]/g, "_");
      for (const v of values) add({ kind: "term", term: v, options, label }, `value of ${key} in ${file}`);
    }
  }

  const allow: RuleSpec[] = [];
  attempt(() => strings(raw.allow, "allow"), []).forEach((term, i) =>
    add({ kind: "term", term, options: { ...defaults, typos: 0 } }, `allow, entry ${i + 1}`, allow),
  );
  if (errors.length) throw new ConfigError(errors);

  if (!listed) {
    warnings.unshift(
      summary.secrets.length
        ? "no terms or rules yet, so only .env values are hidden"
        : "no terms, rules or .env values, so nothing is hidden",
    );
  }
  if (listed > MANY_TERMS)
    warnings.push(`${listed} terms and rules: more than ${MANY_TERMS} can slow down every request`);
  const typoTerms = specs.filter((s) => s.kind === "term" && s.options.typos > 0).length;
  if (typoTerms > MANY_TYPO_TERMS)
    warnings.push(`${typoTerms} terms use typos: more than ${MANY_TYPO_TERMS} can slow down requests`);
  for (const [where, regex] of regexes) {
    if (isSlow(regex))
      warnings.push(
        `${where}: this regex is very slow on long text and could stall requests. Limit its repeats, e.g. {1,64} instead of +`,
      );
  }

  try {
    return {
      port,
      upstream: upstream.replace(/\/+$/, ""),
      images,
      matcher: new Matcher(specs, allow),
      warnings,
      summary,
    };
  } catch (error) {
    return fail((error as Error).message);
  }
}

/** Reads the config and reloads it whenever the file or one of its .env files changes. */
export class ConfigSource {
  private files = new Map<string, string | null>();
  private current: Config | null = null;

  constructor(readonly root: string) {}

  load(): Config {
    const unchanged = this.current && [...this.files].every(([path, content]) => read(path) === content);
    if (unchanged) return this.current!;
    this.current = null;
    this.files.clear();
    const track = (path: string) => {
      const content = read(path);
      this.files.set(path, content);
      return content;
    };
    const text = track(join(this.root, CONFIG_FILE));
    if (text === null) return fail(`not found in ${this.root}`);
    this.current = build(text, (file) => track(resolve(this.root, file)));
    return this.current;
  }
}

function read(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}
