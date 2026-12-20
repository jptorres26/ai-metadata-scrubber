import { ConfidenceRank, type Confidence, type Removal, type Rule, type RuleMatch } from "./rules/types.js";

/** Groups that describe the file itself or are computed by ExifTool: never matched, never writable. */
const IgnoredFamily0 = new Set(["SourceFile", "File", "ExifTool", "Composite", "errors", "warnings"]);

export interface TagValue {
  /** Key as returned by ExifTool with -G0:1:4, e.g. "EXIF:IFD0:Software", "PNG:Parameters", "XMP:XMP-dc:Copy1:Description". */
  key: string;
  family0: string;
  family1: string;
  name: string;
  value: unknown;
}

export interface Finding {
  ruleId: string;
  category: string;
  confidence: Confidence;
  description: string;
  /** Tag key as read, e.g. "EXIF:IFD0:Software". For collapsed rules, the first matching key. */
  key: string;
  /** Tag reference ExifTool accepts for writing, e.g. "IFD0:Software". */
  writeTag: string;
  /** Short, single-line preview of the matched value. */
  preview: string;
  removal: Removal;
  removeGroup?: string;
  /** For list-item removal: the list entries that matched. */
  matchedItems?: string[];
  /** For collapsed rules: how many tags the finding covers. */
  tagCount?: number;
  /**
   * The tag's full value(s) as text. Cleaners for formats ExifTool cannot write
   * (Office, MP3, FLAC, SVG, ...) find the entry to remove by this value.
   */
  values?: string[];
  /** For files inside a .zip archive: the member's path in the archive. */
  member?: string;
}

interface CompiledMatch {
  group?: RegExp;
  tag: RegExp;
  value?: RegExp;
}

export interface CompiledRule extends CompiledMatch {
  rule: Rule;
  when?: CompiledMatch;
}

function compileMatch(m: RuleMatch): CompiledMatch {
  // "g"/"y" make RegExp.test() stateful (it resumes from lastIndex), which would skip matches.
  const flags = (m.flags ?? "i").replace(/[gy]/g, "");
  return {
    group: m.group ? new RegExp(m.group, flags) : undefined,
    tag: new RegExp(m.tag, flags),
    value: m.value ? new RegExp(m.value, flags) : undefined,
  };
}

export function compileRule(rule: Rule): CompiledRule {
  try {
    return { rule, ...compileMatch(rule.match), when: rule.when ? compileMatch(rule.when) : undefined };
  } catch (err) {
    throw new Error(`Rule ${rule.id}: invalid regular expression: ${(err as Error).message}`);
  }
}

function tagMatches(m: CompiledMatch, t: TagValue, strings: string[]): string[] | undefined {
  if (m.group && !m.group.test(`${t.family0}:${t.family1}`)) return undefined;
  // ExifTool names XMP inside an SVG <metadata> block "SvgMetadata<Tag>": match it by the plain tag name too.
  const plain = t.name.startsWith("SvgMetadata") && t.name.length > 11 ? t.name.slice(11) : undefined;
  if (!m.tag.test(t.name) && !(plain && m.tag.test(plain))) return undefined;
  if (!m.value) return [];
  const hits = strings.filter((s) => m.value!.test(s));
  return hits.length ? hits : undefined;
}

/** Splits an ExifTool `-G0:1` key ("EXIF:IFD0:Software", "PNG:Parameters") into its parts. */
export function parseKey(key: string): Omit<TagValue, "value"> {
  // Family-4 "CopyN" marks the 2nd, 3rd, ... instance of a duplicate tag: not part of the group.
  const parts = key.split(":").filter((p, i, a) => !(i > 0 && i < a.length - 1 && /^Copy\d+$/.test(p)));
  if (parts.length >= 3) {
    return { key, family0: parts[0]!, family1: parts.slice(1, -1).join(":"), name: parts.at(-1)! };
  }
  if (parts.length === 2) return { key, family0: parts[0]!, family1: parts[0]!, name: parts[1]! };
  return { key, family0: "", family1: "", name: key };
}

export function toTagValues(raw: Record<string, unknown>): TagValue[] {
  const out: TagValue[] = [];
  for (const [key, value] of Object.entries(raw)) {
    const parsed = parseKey(key);
    if (IgnoredFamily0.has(parsed.family0) || IgnoredFamily0.has(key)) continue;
    out.push({ ...parsed, value });
  }
  return out;
}

export function valueStrings(value: unknown): string[] {
  if (value == null) return [];
  if (Array.isArray(value)) return value.flatMap(valueStrings);
  if (typeof value === "object") return [JSON.stringify(value)];
  return [String(value)];
}

export function preview(value: unknown, max = 100): string {
  const s = valueStrings(value).join(", ").replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

/** Tag reference for writing. ExifTool takes "Family1:Name" (e.g. "IFD0:Software", "XMP-dc:Subject"). */
export function writeTagFor(t: Pick<TagValue, "family1" | "name">): string {
  return `${t.family1}:${t.name}`;
}

/**
 * Match tags against rules. One finding per tag (the most confident rule
 * wins); collapsed rules produce one finding per file.
 */
export function matchTags(tags: TagValue[], rules: CompiledRule[]): Finding[] {
  const ordered = [...rules].sort(
    (a, b) => ConfidenceRank[b.rule.confidence] - ConfidenceRank[a.rule.confidence],
  );
  const byKey = new Map<string, Finding>();
  const collapsed = new Map<string, Finding>();

  // Rules with a `when` condition apply only if another tag in the file meets it.
  const active = ordered.filter((cr) => !cr.when || tags.some((t) => tagMatches(cr.when!, t, valueStrings(t.value)) !== undefined));

  for (const t of tags) {
    const strings = valueStrings(t.value);
    for (const cr of active) {
      const hits = tagMatches(cr, t, strings);
      if (hits === undefined) continue;
      const matchedItems = cr.value ? hits : undefined;
      const { rule } = cr;
      if (rule.collapse) {
        const existing = collapsed.get(rule.id);
        if (existing) existing.tagCount = (existing.tagCount ?? 1) + 1;
        else {
          collapsed.set(rule.id, {
            ruleId: rule.id,
            category: rule.category,
            confidence: rule.confidence,
            description: rule.description,
            key: t.key,
            writeTag: rule.removeGroup ?? writeTagFor(t),
            preview: "",
            removal: rule.removal,
            removeGroup: rule.removeGroup,
            tagCount: 1,
          });
        }
        break;
      }
      // A list tag where only some entries match can lose just those entries.
      let removal = rule.removal;
      if (removal === "list-item" && !(Array.isArray(t.value) && matchedItems && matchedItems.length < strings.length)) {
        removal = "tag";
      }
      byKey.set(t.key, {
        ruleId: rule.id,
        category: rule.category,
        confidence: rule.confidence,
        description: rule.description,
        key: t.key,
        writeTag: rule.removal === "group" && rule.removeGroup ? rule.removeGroup : writeTagFor(t),
        preview: preview(matchedItems && removal === "list-item" ? matchedItems : t.value),
        removal,
        removeGroup: rule.removeGroup,
        matchedItems: removal === "list-item" ? matchedItems : undefined,
        values: strings,
      });
      break;
    }
  }

  for (const f of collapsed.values()) {
    f.preview = `${f.tagCount} tag${f.tagCount === 1 ? "" : "s"}`;
  }
  return [...collapsed.values(), ...byKey.values()];
}
