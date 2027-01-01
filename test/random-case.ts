// Random rules and text for comparing matchers. Text is built from the rules' own words, so that matches are common.
import type { MatchOptions, RuleSpec } from "../src/matcher.ts";

const WORDS =
  "a ac acme Acme me Me nim nimbus Nimbus project by party Party any city s es ies 1 12 4a a4 x.y a+b Ány ány č ł Łódź ß Straße ẞ οδος ΟΔΟΣ İx ﬁ K".split(
    " ",
  );
const GAPS = [
  ..." _-./,|'\"\n\t",
  "",
  "",
  "",
  "  ",
  "\n  12\t",
  "\n4→",
  "\\n",
  "%20",
  "\\u0020",
  "&nbsp;",
  "\u200b",
  "\u0301",
  "'s ",
  "s",
  "es",
  "ies",
  "😀",
  " ".repeat(41),
];
const ESCAPED = ["\\u010d", "%C4%8D", "&#269;", "\\\\u0061cme", "%41cme"];

/** Small seeded generator, so that a failure can be repeated. */
function generator(seed: number) {
  const next = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  return { next, pick: <T>(list: readonly T[]) => list[next(list.length)]! };
}

export function randomCase(seed: number) {
  const { next, pick } = generator(seed);
  const vary = (word: string) =>
    pick([word, word, word.toUpperCase(), word.toLowerCase(), word[0]!.toUpperCase() + word.slice(1)]);
  const options = (): MatchOptions => ({
    case: pick(["insensitive", "insensitive", "sensitive"]),
    accents: pick(["ignore", "exact"]),
    separators: pick(["flexible", "flexible", "exact"]),
    boundary: pick(["word", "word", "none"]),
    plural: next(2) === 0,
    suffixes: pick([[], [], ["ov", "a"]]),
    typos: 0,
    encoded: next(8) === 0,
  });
  const term = () => Array.from({ length: 1 + next(3) }, () => vary(pick(WORDS))).join(pick([" ", " ", "-", "_"]));
  const specs = (count: number): RuleSpec[] =>
    Array.from({ length: count }, () => ({
      kind: "term",
      term: term(),
      options: options(),
      label: pick([undefined, "A", "B"]),
    }));
  const rules = specs(1 + next(12));
  const allow = specs(next(3));
  const piece = () => {
    const spec = pick(rules);
    return next(3) === 0 && spec.kind === "term" ? spec.term : next(12) === 0 ? pick(ESCAPED) : vary(pick(WORDS));
  };
  const text = Array.from({ length: 2 + next(25) }, () => piece() + pick(GAPS)).join("");
  return { rules, allow, text };
}
