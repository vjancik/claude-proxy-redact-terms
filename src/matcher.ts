// Finds sensitive text and replaces it with placeholders.
//
// Text is matched against normalised "views" (accents folded, zero-width characters removed,
// escapes such as \u010d or %20 decoded). Every view keeps a map back to the original offsets,
// so replacements always apply to the original text.
//
// Terms are looked up through an index (see term-index.ts), so the cost depends on the amount of text rather than
// on the number of terms. Regexes and typo matching can't use it and scan the text once per rule.

import { type IndexedTerm, lowerCase, plainRegex, TermIndex } from "./term-index.ts";

export interface MatchOptions {
  case: "insensitive" | "sensitive";
  /** "ignore": Novak also matches Novák. */
  accents: "ignore" | "exact";
  /** "flexible": "Project Nimbus" also matches project_nimbus, ProjectNimbus, project-nimbus... */
  separators: "flexible" | "exact";
  /** "word": must be a whole word, where camelCase and snake_case parts count as words. */
  boundary: "word" | "none";
  plural: boolean;
  /** Extra endings to accept, e.g. ["ov", "om"]. */
  suffixes: string[];
  /** Number of typos to tolerate (0-2). */
  typos: number;
  /** Also match base64 and hex encodings of the term exactly as written. */
  encoded: boolean;
}

export type RuleSpec = { label?: string } & (
  { kind: "term"; term: string; options: MatchOptions } | { kind: "regex"; source: string; caseSensitive: boolean }
);

interface View {
  text: string;
  lower: string;
  /** Offset in the original text for each character, or null when they are identical. */
  map: number[] | null;
  sourceLength: number;
}

interface Range {
  start: number;
  end: number;
}
interface Hit extends Range {
  label?: string;
}
/** A hit before merging. When rules match the same text, the one that comes first in the config wins. */
interface RawHit extends Hit {
  order: number;
}

interface Fuzzy {
  target: string;
  words: number;
  distance: number;
  caseSensitive: boolean;
}

/** A compiled rule is looked up through the index (term) or scans the whole text (regex, fuzzy). */
interface CompiledRule {
  label?: string;
  foldAccents: boolean;
  term?: IndexedTerm;
  regex?: RegExp;
  fuzzy?: Fuzzy;
}

const UNDECOMPOSED: Record<string, string> = {
  ł: "l",
  Ł: "L",
  ø: "o",
  Ø: "O",
  đ: "d",
  Đ: "D",
  ß: "ss",
  ẞ: "SS",
  æ: "ae",
  Æ: "AE",
  œ: "oe",
  Œ: "OE",
  ı: "i",
};
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const ESCAPE =
  /\\+(?:u([0-9a-fA-F]{4})|u\{([0-9a-fA-F]{1,6})\}|x([0-9a-fA-F]{2})|([nrt"'/]))|((?:%[0-9a-fA-F]{2})+)|&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos|nbsp));/y;

function foldChar(char: string, foldAccents: boolean): string {
  if (char <= "\x7f") return char;
  let out = char.normalize("NFKD").replace(/\p{Cf}/gu, "");
  if (foldAccents) out = (UNDECOMPOSED[char] ?? out).replace(/\p{M}/gu, "");
  return out;
}

const foldText = (text: string, foldAccents: boolean) => Array.from(text, (c) => foldChar(c, foldAccents)).join("");

function codePoint(value: number): string {
  return value <= 0x10ffff ? String.fromCodePoint(value) : "\ufffd";
}

/** Decodes one escape starting at `index`, as [decoded text, source length]. */
function decodeAt(source: string, index: number): [string, number] | null {
  ESCAPE.lastIndex = index;
  const m = ESCAPE.exec(source);
  if (!m) return null;
  const length = m[0].length;
  const hex = m[1] ?? m[2] ?? m[3] ?? m[7];
  if (hex) return [codePoint(parseInt(hex, 16)), length];
  if (m[4]) return [{ n: "\n", r: "\r", t: "\t" }[m[4]] ?? m[4], length];
  if (m[5]) return [Buffer.from(m[5].replaceAll("%", ""), "hex").toString("utf8"), length];
  if (m[6]) return [codePoint(Number(m[6])), length];
  return [ENTITIES[m[8]!]!, length];
}

function buildView(source: string, foldAccents: boolean, decode: boolean): View {
  // eslint-disable-next-line no-control-regex
  if (!decode && /^[\x00-\x7f]*$/.test(source)) {
    return { text: source, lower: lowerCase(source), map: null, sourceLength: source.length };
  }
  const parts: string[] = [];
  const map: number[] = [];
  for (let i = 0; i < source.length;) {
    const code = source.charCodeAt(i);
    // Plain ASCII needs no change, so it is copied in runs up to the next accent or possible escape.
    if (code < 0x80 && !(decode && (code === 92 || code === 37 || code === 38))) {
      let end = i + 1;
      for (; end < source.length; end++) {
        const c = source.charCodeAt(end);
        if (c >= 0x80 || (decode && (c === 92 || c === 37 || c === 38))) break;
      }
      parts.push(source.slice(i, end));
      for (; i < end; i++) map.push(i);
      continue;
    }
    let text: string;
    let length: number;
    const decoded = decode && (code === 92 || code === 37 || code === 38) ? decodeAt(source, i) : null;
    if (decoded) {
      text = foldText(decoded[0], foldAccents);
      length = decoded[1];
    } else {
      const char = code < 0x80 ? source[i]! : String.fromCodePoint(source.codePointAt(i)!);
      text = foldChar(char, foldAccents);
      length = char.length;
    }
    parts.push(text);
    for (let k = 0; k < text.length; k++) map.push(i);
    i += length;
  }
  const text = parts.join("");
  return { text, lower: lowerCase(text), map, sourceLength: source.length };
}

function toSource(view: View, start: number, end: number): Range {
  if (!view.map) return { start, end };
  const from = view.map[start]!;
  let to = end;
  // Several characters can come from one source character (ß -> ss): never stop inside it.
  while (to < view.map.length && view.map[to] === view.map[end - 1]) to++;
  return { start: from, end: to < view.map.length ? view.map[to]! : view.sourceLength };
}

const escapeRegex = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

const GAP_CHARS = String.raw`[\s_.\-/\\*#+"',|;:]{0,40}`;
/** Separators between words, including a line break followed by a line number from the Read tool. */
const GAP = String.raw`${GAP_CHARS}(?:\n[ \t]*\d+[\t→]${GAP_CHARS})?`;
// (?-i:...) keeps upper/lower-case classes meaningful inside case-insensitive patterns.
const CAMEL = String.raw`(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})`;

function leftBoundary(char: string): string {
  if (/\p{L}/u.test(char)) return String.raw`(?-i:(?<!\p{L})|${CAMEL})`;
  return /\p{N}/u.test(char) ? String.raw`(?<!\p{N})` : "";
}
function rightBoundary(char: string): string {
  if (/\p{L}/u.test(char)) return String.raw`(?-i:(?!\p{L})|${CAMEL})`;
  return /\p{N}/u.test(char) ? String.raw`(?!\p{N})` : "";
}

/** Encoded forms of a value. Base64 is computed for all three byte alignments. */
function encodedForms(value: string): string[] {
  const bytes = Buffer.from(value, "utf8");
  const forms = [bytes.toString("hex"), bytes.toString("hex").toUpperCase()];
  for (const shift of [0, 1, 2]) {
    const padded = Buffer.concat([Buffer.alloc(shift), bytes]);
    const core = padded.toString("base64").slice([0, 2, 3][shift], Math.floor((padded.length * 8) / 6));
    forms.push(core, core.replaceAll("+", "-").replaceAll("/", "_"));
  }
  return [...new Set(forms)].filter((form) => form.length >= 6);
}

function compile(spec: RuleSpec): CompiledRule[] {
  const { label } = spec;
  if (spec.kind === "regex") {
    const regex = new RegExp(spec.source, spec.caseSensitive ? "gu" : "giu");
    if (regex.test("")) throw new Error("the regex matches empty text");
    regex.lastIndex = 0;
    return [{ label, foldAccents: false, regex }];
  }

  const { options } = spec;
  const foldAccents = options.accents === "ignore";
  const term = foldText(spec.term, foldAccents).trim();
  const tokens = options.separators === "flexible" ? term.split(/[\s_-]+/).filter(Boolean) : [term];
  if (!tokens.some((t) => /[\p{L}\p{N}]/u.test(t))) throw new Error("a term needs at least one letter or digit");

  const caseSensitive = options.case === "sensitive";
  const first = tokens[0]!;
  const last = tokens.at(-1)!;
  const endsWithLetter = /\p{L}$/u.test(last);
  const endsWithY = options.plural && /[^aeiou]y$/i.test(last);

  const patterns = tokens.map(escapeRegex);
  if (endsWithY) patterns[patterns.length - 1] = `${escapeRegex(last.slice(0, -1))}(?:y|ies)`;
  const suffixes = [...(options.plural ? ["s", "es"] : []), ...options.suffixes.map((s) => foldText(s, foldAccents))];
  const suffix = endsWithLetter && suffixes.length ? `(?:${suffixes.map(escapeRegex).join("|")})?` : "";
  const word = options.boundary === "word";
  const indexed: IndexedTerm = {
    words: tokens.map((t, i) => lowerCase(endsWithY && i === tokens.length - 1 ? t.slice(0, -1) : t)),
    patterns,
    gap: GAP,
    before: word ? leftBoundary(Array.from(first)[0]!) : "",
    after: suffix + (word ? rightBoundary(Array.from(last).at(-1)!) : ""),
    caseSensitive,
  };
  const rules: CompiledRule[] = [{ label, foldAccents, term: indexed }];

  if (options.typos > 0) {
    const target = tokens.join("");
    if (target.length < (options.typos === 1 ? 5 : 8)) {
      throw new Error(`typos = ${options.typos} needs a term of at least ${options.typos === 1 ? 5 : 8} characters`);
    }
    rules.push({
      label,
      foldAccents,
      fuzzy: {
        target: caseSensitive ? target : lowerCase(target),
        words: tokens.length,
        distance: options.typos,
        caseSensitive,
      },
    });
  }
  if (options.encoded) {
    for (const form of encodedForms(spec.term)) {
      rules.push({
        label,
        foldAccents: false,
        term: {
          words: [lowerCase(form)],
          patterns: [escapeRegex(form)],
          gap: "",
          before: "",
          after: "",
          caseSensitive: true,
        },
      });
    }
  }
  return rules;
}

/** Edit distance counting a swap of neighbours as one typo; returns limit + 1 when exceeded. */
function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let beforePrevious: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1];
      let cost = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + (same ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        cost = Math.min(cost, beforePrevious[j - 2]! + 1);
      }
      row.push(cost);
    }
    if (Math.min(...row) > limit) return limit + 1;
    beforePrevious = previous;
    previous = row;
  }
  return previous[b.length]!;
}

const WHOLE_WORDS = /[\p{L}\p{N}]+/gu;
const WORD_PARTS = /\p{Lu}+(?!\p{Ll})|\p{Lu}?\p{Ll}+|\p{L}|\p{N}+/gu;

function* fuzzyMatches(view: View, rule: Fuzzy): Generator<Range> {
  const haystack = rule.caseSensitive ? view.text : view.lower;
  for (const pattern of [WHOLE_WORDS, WORD_PARTS]) {
    const words = Array.from(view.text.matchAll(pattern), (m) => ({ start: m.index, end: m.index + m[0].length }));
    for (let i = 0; i < words.length; i++) {
      let joined = "";
      for (let n = 0; n < rule.words && i + n < words.length; n++) {
        const current = words[i + n]!;
        if (n > 0 && current.start - words[i + n - 1]!.end > 3) break;
        joined += haystack.slice(current.start, current.end);
        if (joined.length > rule.target.length + rule.distance + 1) break;
        const singular = joined.replace(/s$/i, "");
        if (
          editDistance(joined, rule.target, rule.distance) <= rule.distance ||
          editDistance(singular, rule.target, rule.distance) <= rule.distance
        ) {
          yield { start: words[i]!.start, end: current.end };
        }
      }
    }
  }
}

/** The rules of one matcher, split by how they are searched. */
class RuleSet {
  private readonly indexes: { foldAccents: boolean; index: TermIndex<{ label?: string; order: number }> }[] = [];
  private readonly scanned: (CompiledRule & { order: number })[];

  constructor(compiled: CompiledRule[], useIndex = true) {
    const rules = compiled.map((rule, order) => ({
      ...rule,
      order,
      ...(rule.term && !useIndex && { term: undefined, regex: plainRegex(rule.term) }),
    }));
    this.scanned = rules.filter((r) => !r.term);
    for (const foldAccents of [true, false]) {
      const terms = rules.flatMap(({ term, label, order, ...r }) =>
        term && r.foldAccents === foldAccents ? [{ ...term, value: { label, order } }] : [],
      );
      if (terms.length) this.indexes.push({ foldAccents, index: new TermIndex(terms) });
    }
  }

  find(source: string): RawHit[] {
    const hits: RawHit[] = [];
    const decodes = /[\\%&]/.test(source) ? [false, true] : [false];
    for (const decode of decodes) {
      const views = new Map<boolean, View>();
      const view = (fold: boolean) => {
        let v = views.get(fold);
        if (!v) views.set(fold, (v = buildView(source, fold, decode)));
        return v;
      };
      for (const { foldAccents, index } of this.indexes) {
        const v = view(foldAccents);
        index.search(v.text, v.lower, (start, end, rule) => hits.push({ ...toSource(v, start, end), ...rule }));
      }
      for (const { label, order, foldAccents, fuzzy, regex } of this.scanned) {
        const v = view(foldAccents);
        const matches = fuzzy
          ? fuzzyMatches(v, fuzzy)
          : Array.from(v.text.matchAll(regex!), (m) => ({ start: m.index, end: m.index + m[0].length }));
        for (const m of matches) if (m.end > m.start) hits.push({ ...toSource(v, m.start, m.end), label, order });
      }
    }
    return hits;
  }
}

const placeholderError = (label?: string) =>
  new Error(`a term matches the placeholder ${label ? "label of a rule" : "text [REDACTED]"}`);

/** Throws when a rule can't be used. Messages never quote the term. */
export function validate(spec: RuleSpec) {
  if (new RuleSet(compile(spec)).find(placeholder(spec.label)).length) throw placeholderError(spec.label);
}

const CACHE_MAX_CHARS = 32_000_000;
/** Rough memory cost of a cache entry besides its text, in characters. */
const CACHE_ENTRY_CHARS = 50;

export class Matcher {
  private readonly rules: RuleSet;
  private readonly allowed: RuleSet;
  // Each request resends the whole conversation, so most strings have been seen before.
  private cache = new Map<string, string>();
  private previousCache = new Map<string, string>();
  private cachedChars = 0;

  /** Without the index, results are the same but slow. Tests use that as the reference. */
  constructor(specs: RuleSpec[], allow: RuleSpec[] = [], useIndex = true) {
    this.rules = new RuleSet(specs.flatMap(compile), useIndex);
    this.allowed = new RuleSet(allow.flatMap(compile), useIndex);
    for (const label of new Set(specs.map((s) => s.label))) {
      if (this.find(placeholder(label)).length) throw placeholderError(label);
    }
  }

  /** Non-overlapping hits in order of position. */
  find(source: string): Hit[] {
    let hits = this.rules.find(source);
    if (!hits.length) return hits;
    const allowed = this.allowed.find(source);
    hits = hits.filter((h) => !allowed.some((a) => a.start <= h.start && h.end <= a.end));
    hits.sort((a, b) => a.start - b.start || b.end - a.end || a.order - b.order);
    const merged: Hit[] = [];
    for (const hit of hits) {
      const last = merged.at(-1);
      if (last && hit.start < last.end) {
        last.end = Math.max(last.end, hit.end);
        last.label ??= hit.label;
      } else merged.push({ start: hit.start, end: hit.end, label: hit.label });
    }
    return merged;
  }

  matches(source: string): boolean {
    return this.redact(source) !== source;
  }

  /** Replaces every hit. The result is guaranteed to contain no further hits. */
  redact(source: string, onHit?: (label: string) => void): string {
    if (!source) return source;
    const cached = this.cache.get(source) ?? this.previousCache.get(source);
    if (cached !== undefined) return this.remember(source, cached);

    let text = source;
    for (let pass = 0; ; pass++) {
      const hits = this.find(text);
      if (!hits.length) break;
      if (pass === 5) throw new Error("text still contains sensitive terms after redaction");
      let out = "";
      let position = 0;
      for (const hit of hits) {
        out += text.slice(position, hit.start) + placeholder(hit.label);
        position = hit.end;
        onHit?.(hit.label ?? "unlabelled");
      }
      text = out + text.slice(position);
    }
    return this.remember(source, text);
  }

  private remember(source: string, result: string): string {
    if (this.cache.has(source)) return result;
    this.cachedChars += source.length + CACHE_ENTRY_CHARS;
    if (this.cachedChars > CACHE_MAX_CHARS) {
      this.previousCache = this.cache;
      this.cache = new Map();
      this.cachedChars = source.length + CACHE_ENTRY_CHARS;
    }
    this.cache.set(source, result);
    return result;
  }
}

export const placeholder = (label?: string) => (label ? `[REDACTED:${label}]` : "[REDACTED]");
export const PLACEHOLDER_PATTERN = /\[REDACTED(?::[A-Za-z0-9_.-]+)?\]/g;
