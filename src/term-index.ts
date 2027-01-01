// Finds many terms in one pass over the text.
//
// One word of every term is stored in a letter tree. At each position, the text is followed down the tree, which
// usually ends after a letter or two. Where a stored word is found, that term's own pattern decides whether the
// whole term is really there, so the index never changes what matches: it only skips work.

/** A term as patterns for its words, with everything needed to match it in full. */
export interface IndexedTerm {
  /** Lower-case text that has to be present for each pattern to match. */
  words: string[];
  patterns: string[];
  /** Pattern for what may stand between two words. */
  gap: string;
  before: string;
  after: string;
  caseSensitive: boolean;
}

interface Entry<T> {
  term: IndexedTerm;
  value: T;
  /** Which word of the term is stored in the tree. */
  anchor: number;
  /** Matches the whole term from the anchor's position. Created when first needed. */
  regex?: RegExp;
  /** End of this term's last match in the current search, to skip overlapping matches as matchAll does. */
  lastEnd: number;
  search: number;
}

interface Node<T> {
  next: Map<number, Node<T>>;
  entries: Entry<T>[];
}

// Longer words are cut off: this is enough to tell them apart.
const MAX_DEPTH = 24;

/** Lower-cases without changing the length, so that offsets stay valid. */
export function lowerCase(text: string): string {
  // Greek has two lower-case sigmas, chosen by position. Patterns treat them as equal, so the index must too.
  const lower = text.toLowerCase().replaceAll("ς", "σ");
  if (lower.length === text.length) return lower;
  return Array.from(text, (c) => (c.toLowerCase().length === c.length ? c.toLowerCase() : c)).join("");
}

export class TermIndex<T> {
  private readonly root: Node<T> = { next: new Map(), entries: [] };
  /** The root's ASCII children. Every position in a text starts here, and an array is faster than a Map. */
  private readonly first: (Node<T> | undefined)[] = new Array(128).fill(undefined);
  private searches = 0;

  constructor(terms: (IndexedTerm & { value: T })[]) {
    const counts = new Map<string, number>();
    for (const { words } of terms) for (const w of new Set(words)) counts.set(w, (counts.get(w) ?? 0) + 1);
    // A word shared by many terms, or a very short one, leads to many checks for nothing.
    const cost = (word: string) => counts.get(word)! / 8 ** Math.min(word.length, 5);

    for (const { value, ...term } of terms) {
      let anchor = 0;
      term.words.forEach((word, i) => {
        if (cost(word) < cost(term.words[anchor]!)) anchor = i;
      });
      let node = this.root;
      for (const unit of term.words[anchor]!.slice(0, MAX_DEPTH).split("")) {
        const code = unit.charCodeAt(0);
        let child = node.next.get(code);
        if (!child) node.next.set(code, (child = { next: new Map(), entries: [] }));
        node = child;
      }
      node.entries.push({ term, value, anchor, lastEnd: 0, search: 0 });
    }
    for (const [code, node] of this.root.next) if (code < 128) this.first[code] = node;
  }

  /** `lower` must be `lowerCase(text)`. */
  search(text: string, lower: string, onMatch: (start: number, end: number, value: T) => void) {
    const search = ++this.searches;
    for (let position = 0; position < lower.length; position++) {
      const code = lower.charCodeAt(position);
      let node = code < 128 ? this.first[code] : this.root.next.get(code);
      for (let next = position + 1; node; next++) {
        for (const entry of node.entries) {
          const regex = (entry.regex ??= anchoredRegex(entry));
          regex.lastIndex = position;
          const match = regex.exec(text);
          if (!match) continue;
          const start = position - (match[1]?.length ?? 0);
          if (entry.search === search && start < entry.lastEnd) continue;
          entry.search = search;
          entry.lastEnd = position + match[0].length;
          onMatch(start, entry.lastEnd, entry.value);
        }
        node = next < lower.length ? node.next.get(lower.charCodeAt(next)) : undefined;
      }
    }
  }
}

function anchoredRegex({ term, anchor }: Entry<unknown>): RegExp {
  const { patterns, gap, before, after, caseSensitive } = term;
  const rest = patterns.slice(anchor).join(gap) + after;
  // Words before the anchor are matched backwards; the group tells where the term starts.
  const source = anchor ? `(?<=(${before}${patterns.slice(0, anchor).join(gap)}${gap}))${rest}` : before + rest;
  return new RegExp(source, caseSensitive ? "uy" : "iuy");
}

/** Matches the whole term anywhere, without the index. */
export function plainRegex({ patterns, gap, before, after, caseSensitive }: IndexedTerm): RegExp {
  return new RegExp(before + patterns.join(gap) + after, caseSensitive ? "gu" : "giu");
}
