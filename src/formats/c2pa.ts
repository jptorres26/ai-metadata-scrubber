/**
 * Content Credentials (C2PA) read in detail with the Content Authenticity Initiative's official
 * library, @contentauth/c2pa-node (an optional dependency: without it, ExifTool's C2PA detection
 * is used alone). Reports which tool made the file, whether the credential says it is
 * AI-generated, who signed it and whether the signature checks out. Reading never goes online:
 * remote manifests and certificate-revocation (OCSP) lookups are turned off.
 */
import { extname } from "node:path";

const Mime: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif",
  tif: "image/tiff", tiff: "image/tiff", dng: "image/x-adobe-dng", heic: "image/heic", heif: "image/heif",
  avif: "image/avif", jxl: "image/jxl", svg: "image/svg+xml",
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", m4a: "audio/mp4", mp3: "audio/mpeg",
  wav: "audio/wav", avi: "video/x-msvideo", pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

interface C2paModule {
  Reader: { fromAsset(asset: { path: string; mimeType?: string }, context?: unknown): Promise<{ json(): unknown } | null> };
  Context: new (settings?: unknown) => unknown;
}

let loaded: Promise<{ mod: C2paModule; context: unknown } | undefined> | undefined;

/** The CAI library, or undefined when it is not installed or its native part can't load. */
export function loadC2pa(): Promise<{ mod: C2paModule; context: unknown } | undefined> {
  loaded ??= (async () => {
    try {
      const name = "@contentauth/c2pa-node";
      const mod = (await import(name)) as C2paModule;
      const context = new mod.Context({
        verify: { remoteManifestFetch: false, ocspFetch: false, verifyTrust: false, verifyTimestampTrust: false },
      });
      return { mod, context };
    } catch {
      return undefined;
    }
  })();
  return loaded;
}

export function c2paMimeType(file: string, detectedExt?: string): string | undefined {
  const ext = (detectedExt && detectedExt !== "zip" ? detectedExt : extname(file).slice(1)).toLowerCase();
  return Mime[ext];
}

const AiSourceRE = /trainedAlgorithmicMedia|compositeWithTrainedAlgorithmicMedia|algorithmicMedia|compositeSynthetic|trainedAlgorithmicData/i;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export interface C2paDetails {
  generator?: string;
  aiSource?: string;
  softwareAgents: string[];
  actions: string[];
  signer?: string;
  signedAt?: string;
  signature: "valid" | "invalid" | "unknown";
  failures: string[];
  manifests: number;
}

/** Pulls the useful facts out of a manifest store (Reader.json()). */
export function summariseStore(store: unknown): C2paDetails | undefined {
  const s = obj(store);
  const manifests = obj(s?.["manifests"]);
  if (!s || !manifests) return undefined;
  const activeId = str(s["active_manifest"]);
  const active = obj(activeId ? manifests[activeId] : Object.values(manifests)[0]);
  if (!active) return undefined;
  const genInfo = arr(active["claim_generator_info"]).map(obj).filter(Boolean) as Json[];
  const generator =
    genInfo.map((g) => [str(g["name"]), str(g["version"])].filter(Boolean).join(" ")).filter(Boolean).join(", ") || str(active["claim_generator"]);
  const softwareAgents = new Set<string>();
  const actions = new Set<string>();
  let aiSource: string | undefined;
  // Look at every manifest: an AI step can sit in an ingredient's history, not only the last edit.
  for (const m of Object.values(manifests).map(obj)) {
    for (const a of arr(m?.["assertions"]).map(obj)) {
      if (!a || !/^c2pa\.actions/.test(str(a["label"]) ?? "")) continue;
      for (const act of arr(obj(a["data"])?.["actions"]).map(obj)) {
        if (!act) continue;
        const name = str(act["action"]);
        if (name) actions.add(name.replace(/^c2pa\./, ""));
        const dst = str(act["digitalSourceType"]);
        if (dst && AiSourceRE.test(dst)) aiSource ??= dst.split("/").pop();
        const agent = act["softwareAgent"];
        const agentName = str(agent) ?? str(obj(agent)?.["name"]);
        if (agentName) softwareAgents.add(agentName);
      }
    }
  }
  const sig = obj(active["signature_info"]);
  const results = obj(obj(s["validation_results"])?.["activeManifest"]);
  // Trust is not checked (no trust list is configured), so "untrusted signer" is not a failure here.
  const failures = arr(results?.["failure"])
    .map((f) => str(obj(f)?.["code"]))
    .filter((c): c is string => !!c && !/untrusted|ocsp/i.test(c));
  const state = str(s["validation_state"]);
  const signature = failures.length || /invalid/i.test(state ?? "") ? "invalid" : results || state ? "valid" : "unknown";
  return {
    generator,
    aiSource,
    softwareAgents: [...softwareAgents],
    actions: [...actions],
    signer: str(sig?.["common_name"]) ?? str(sig?.["issuer"]),
    signedAt: str(sig?.["time"]),
    signature,
    failures,
    manifests: Object.keys(manifests).length,
  };
}

export function describe(d: C2paDetails): string {
  const parts: string[] = [];
  if (d.aiSource) parts.push(`says AI-generated (${d.aiSource})`);
  if (d.generator) parts.push(`made with ${d.generator}`);
  if (d.softwareAgents.length) parts.push(`software: ${d.softwareAgents.slice(0, 3).join(", ")}`);
  if (d.actions.length) parts.push(`actions: ${d.actions.slice(0, 5).join(", ")}`);
  if (d.signer) parts.push(`signed by ${d.signer}${d.signedAt ? ` on ${d.signedAt.slice(0, 10)}` : ""}`);
  parts.push(d.signature === "valid" ? "signature intact" : d.signature === "invalid" ? `signature broken (${d.failures.slice(0, 2).join(", ") || "invalid"})` : "signature not checked");
  return parts.join("; ");
}

/** Extra tags for the scanner (group "C2PA"), or {} when there is no manifest or no library. */
export async function readC2paExtra(file: string, detectedExt?: string): Promise<Record<string, unknown>> {
  const mimeType = c2paMimeType(file, detectedExt);
  if (!mimeType) return {};
  const lib = await loadC2pa();
  if (!lib) return {};
  let reader;
  try {
    reader = await lib.mod.Reader.fromAsset({ path: file, mimeType }, lib.context);
  } catch {
    return {}; // no manifest, or one the library can't parse (ExifTool may still see it)
  }
  if (!reader) return {};
  const d = summariseStore(reader.json());
  if (!d) return {};
  const out: Record<string, unknown> = { "C2PA:Manifest:Summary": describe(d) };
  if (d.generator) out["C2PA:Manifest:ClaimGenerator"] = d.generator;
  if (d.aiSource) out["C2PA:Manifest:DigitalSourceType"] = d.aiSource;
  if (d.signer) out["C2PA:Manifest:Signer"] = d.signer;
  return out;
}
