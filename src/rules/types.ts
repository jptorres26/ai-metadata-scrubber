/**
 * How sure a rule is that a match means "AI-generated content".
 *  - high:   the metadata exists only because an AI tool or a provenance
 *            standard put it there (C2PA manifests, IPTC trainedAlgorithmicMedia,
 *            Stable Diffusion / ComfyUI generation parameters).
 *  - medium: a generator/software field names a known AI product.
 *  - low:    free-text labels such as "AI generated" in a caption or keyword.
 */
export type Confidence = "high" | "medium" | "low";

export const ConfidenceRank: Record<Confidence, number> = { low: 0, medium: 1, high: 2 };

/**
 * What to do with a matched tag when cleaning.
 *  - tag:       delete the whole tag (e.g. `IFD0:Software`)
 *  - group:     delete a whole metadata group (`removeGroup`, e.g. `JUMBF:all`)
 *  - list-item: remove only the matching entries from a list tag
 *               (e.g. drop "AI generated" from `XMP-dc:Subject`, keep the rest).
 *               Falls back to `tag` when ExifTool has no exact-edit support for it.
 *  - none:      report only
 */
export type Removal = "tag" | "group" | "list-item" | "none";

export interface RuleMatch {
  /** Regex (source) tested against "Family0:Family1", e.g. "EXIF:IFD0", "XMP:XMP-iptcExt", "PNG:PNG". */
  group?: string;
  /** Regex (source) tested against the bare tag name, e.g. "Software". */
  tag: string;
  /** Regex (source) tested against the value (each element, for lists). Omit to match any value. */
  value?: string;
  /** Regex flags. Default "i". */
  flags?: string;
}

export interface Rule {
  id: string;
  category: string;
  description: string;
  confidence: Confidence;
  match: RuleMatch;
  removal: Removal;
  /** Apply only when some other tag in the same file matches this (e.g. Software = NovelAI). */
  when?: RuleMatch;
  /** For removal "group": the ExifTool group to delete, e.g. "JUMBF:all". */
  removeGroup?: string;
  /** Report every tag the rule matches as a single finding per file (used for C2PA, which has dozens of tags). */
  collapse?: boolean;
  /**
   * Built-in check that looks at the file itself instead of its tags (its `match` never matches).
   * "office-structure": Word/Excel/PowerPoint files built by a program rather than saved by an office app.
   */
  detector?: "office-structure";
}
