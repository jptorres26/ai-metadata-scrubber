/**
 * Start-tag ... end-marker spans in untrusted text, found in one pass.
 *
 * A regex such as /<x\b[\s\S]*?<\/x>/g rescans the rest of the text for every "<x" that has no
 * "</x>" after it, so its time grows with the square of the input: a crafted 3 MB SVG or Office
 * part takes minutes. These helpers give the same results (the first end marker after each start,
 * no overlaps) in linear time: each end marker is looked for only once past any given point.
 */

export interface Span {
  /** The start match (its groups are available). */
  open: RegExpExecArray;
  start: number;
  /** Just after the start match. */
  innerStart: number;
  /** Where the end marker begins. */
  innerEnd: number;
  /** Just after the end marker. */
  end: number;
}

/**
 * Each span from a match of `open` (a global regex) to the first match of `close(open)` after it,
 * in order and without overlaps, like matchAll on /OPEN[\s\S]*?CLOSE/g. `close` must give the
 * same RegExp source for the same end marker (it is cached by source and flags). A start whose
 * end marker never comes is skipped, as the regex would skip it, and so is one `accept` refuses.
 */
export function* spans(text: string, open: RegExp, close: (m: RegExpExecArray) => RegExp, accept?: (m: RegExpExecArray) => boolean): Generator<Span> {
  if (!open.global) throw new Error("spans: the start pattern must be global");
  // For each end marker: no match at or after this index.
  const missingFrom = new Map<string, number>();
  open.lastIndex = 0;
  for (let m = open.exec(text); m; m = open.exec(text)) {
    if (m[0] === "") {
      open.lastIndex++;
      continue;
    }
    if (accept && !accept(m)) continue;
    const innerStart = m.index + m[0].length;
    const c = close(m);
    const key = `${c.flags}/${c.source}`;
    if ((missingFrom.get(key) ?? Infinity) <= innerStart) continue;
    const re = new RegExp(c.source, c.flags.includes("g") ? c.flags : c.flags + "g");
    re.lastIndex = innerStart;
    const e = re.exec(text);
    if (!e) {
      missingFrom.set(key, innerStart);
      continue;
    }
    yield { open: m, start: m.index, innerStart, innerEnd: e.index, end: e.index + e[0].length };
    open.lastIndex = e.index + e[0].length;
  }
}

/** Replace each span with `fn(whole, span)`; text outside the spans is kept as it is. */
export function replaceSpans(
  text: string,
  open: RegExp,
  close: (m: RegExpExecArray) => RegExp,
  fn: (whole: string, s: Span) => string,
  accept?: (m: RegExpExecArray) => boolean,
): string {
  let out = "";
  let pos = 0;
  for (const s of spans(text, open, close, accept)) {
    out += text.slice(pos, s.start) + fn(text.slice(s.start, s.end), s);
    pos = s.end;
  }
  return out + text.slice(pos);
}

/** The first span, or undefined. */
export function firstSpan(text: string, open: RegExp, close: (m: RegExpExecArray) => RegExp): Span | undefined {
  return spans(text, open, close).next().value ?? undefined;
}

/**
 * Remove the ranges for which `drop` is true, together with the spaces and tabs before each one
 * (its indent) and one line break after it, so no blank line is left behind. Replaces patterns
 * like /[ \t]*<x>...(?:\r?\n)?/, whose leading [ \t]* is slow on long runs of spaces.
 */
export function removeRanges(text: string, ranges: Iterable<{ start: number; end: number }>, drop: (whole: string) => boolean): { text: string; removed: number } {
  let out = "";
  let pos = 0;
  let removed = 0;
  for (const r of ranges) {
    if (!drop(text.slice(r.start, r.end))) continue;
    let from = r.start;
    while (from > pos && (text[from - 1] === " " || text[from - 1] === "\t")) from--;
    let to = r.end;
    if (text.startsWith("\r\n", to)) to += 2;
    else if (text[to] === "\n") to += 1;
    out += text.slice(pos, from);
    pos = to;
    removed++;
  }
  return { text: out + text.slice(pos), removed };
}

/** Every match of a global `re` as a range (for removeRanges). */
export function* matchRanges(text: string, re: RegExp): Generator<{ start: number; end: number; m: RegExpExecArray }> {
  if (!re.global) throw new Error("matchRanges: the pattern must be global");
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[0] === "") {
      re.lastIndex++;
      continue;
    }
    yield { start: m.index, end: m.index + m[0].length, m };
  }
}
