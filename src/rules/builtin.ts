import type { Rule } from "./types.js";

/** Known AI image / video / audio / text generators, as they appear in Software, CreatorTool, Producer, etc. */
export const AiGeneratorPattern = [
  "midjourney",
  "dall[-·.\\s]?e",
  "openai",
  "chat\\s?gpt",
  "gpt-?4o?(?:\\s|-)?image",
  "gpt-image",
  "\\bsora\\b",
  "stable[\\s_-]?diffusion",
  "\\bsdxl\\b",
  "stability\\.?ai",
  "dreamstudio",
  "automatic1111",
  "\\ba1111\\b",
  "comfyui",
  "invoke\\s?ai",
  "fooocus",
  "novel\\s?ai",
  "adobe firefly",
  "\\bfirefly\\b",
  "\\bimagen\\b",
  "google\\s+gemini",
  "\\bgemini\\b",
  "made with google ai",
  "google\\s+veo",
  "leonardo\\.?ai",
  "ideogram",
  "flux\\.1",
  "black forest labs",
  "runway\\s?(?:ml|gen-?\\d)",
  "pika\\s?labs",
  "kling\\s?ai",
  "\\bkling\\b",
  "\\bhailuo\\b",
  "luma\\s?ai",
  "dream machine",
  "\\bgrok\\b",
  "bing image creator",
  "microsoft designer",
  "image creator from microsoft",
  "copilot designer",
  "meta ai",
  "imagined with ai",
  "nightcafe",
  "craiyon",
  "playground\\s?ai",
  "\\bkrea\\b",
  "recraft",
  "\\bsuno\\b",
  "\\budio\\b",
  "elevenlabs",
].join("|");

const ParamSignature = [
  // AUTOMATIC1111 / Forge / Fooocus "parameters" text
  "Negative prompt:",
  "Steps:\\s*\\d+",
  "Sampler:\\s*\\S",
  "CFG scale:\\s*\\d",
  // ComfyUI prompt/workflow JSON
  "\"class_type\"\\s*:",
  "\"KSampler",
  // NovelAI / InvokeAI JSON
  "\"sampler\"\\s*:",
  "\"cfg_scale\"\\s*:",
  "\"noise_schedule\"\\s*:",
].join("|");

/**
 * PNG text-chunk keywords written by AI tools. ExifTool does not know most of
 * these, so it can read them but not delete them by name. The scrubber
 * generates an ExifTool config file that defines them (see exiftoolConfig.ts).
 * Map: PNG keyword -> ExifTool tag name.
 */
export const AiPngKeywords: Record<string, string> = {
  parameters: "Parameters",
  prompt: "Prompt",
  workflow: "Workflow",
  Dream: "Dream",
  "sd-metadata": "Sd-metadata",
  invokeai_metadata: "Invokeai_metadata",
  invokeai_graph: "Invokeai_graph",
  generation_data: "Generation_data",
  "fooocus_scheme": "Fooocus_scheme",
};

export const BuiltinRules: Rule[] = [
  {
    id: "c2pa-jumbf",
    category: "c2pa",
    description: "C2PA / Content Credentials manifest (JUMBF box)",
    confidence: "high",
    match: { group: "^JUMBF:", tag: ".*" },
    removal: "group",
    removeGroup: "JUMBF:all",
    collapse: true,
  },
  {
    id: "c2pa-xmp-provenance",
    category: "c2pa",
    description: "XMP pointer to a C2PA manifest",
    confidence: "high",
    match: { group: "^XMP:", tag: "^Provenance$", value: "c2pa|jumbf" },
    removal: "tag",
  },
  {
    id: "iptc-digital-source-type",
    category: "iptc-source",
    description: "IPTC DigitalSourceType says the content was made or edited by AI",
    confidence: "high",
    match: {
      tag: "^DigitalSourceType$",
      value: "trainedAlgorithmicMedia|compositeWithTrainedAlgorithmicMedia|algorithmicMedia|compositeSynthetic|algorithmicallyEnhanced",
    },
    removal: "tag",
  },
  {
    id: "gen-params-png-chunk",
    category: "gen-params",
    description: "PNG text chunk written by an AI image generator (prompt, workflow, parameters)",
    confidence: "high",
    match: {
      group: "^PNG:",
      tag: "^(" + Object.values(AiPngKeywords).map((n) => n.replace(/[-]/g, "\\-")).join("|") + ")$",
    },
    removal: "tag",
  },
  {
    id: "gen-params-signature",
    category: "gen-params",
    description: "Generation parameters (prompt, sampler, seed, CFG) embedded in a text field",
    confidence: "high",
    match: { tag: ".*", value: ParamSignature },
    removal: "tag",
  },
  {
    id: "generator-software",
    category: "generator",
    description: "Software / creator-tool field names an AI generator",
    confidence: "medium",
    match: {
      tag:
        "^(Software|CreatorTool|Producer|Creator|Encoder|EncodedBy|EncoderSettings|Make|Model|Artist|Author|Credit|Source|" +
        "HistorySoftwareAgent|Generator|Application|AppVersion|Comment|UserComment|ImageDescription|Description|" +
        "Copyright|Rights|Contributor|Publisher|Title|ClaimGenerator)$",
      value: AiGeneratorPattern,
    },
    removal: "tag",
  },
  {
    id: "ai-label",
    category: "ai-labels",
    description: "Free-text label saying the content is AI generated",
    confidence: "low",
    match: {
      tag:
        "^(Subject|Keywords|XPKeywords|LastKeywordXMP|HierarchicalSubject|TagsList|CatalogSets|Description|ImageDescription|" +
        "Caption-Abstract|Comment|XPComment|UserComment|Title|XPTitle|Headline|Credit|Source|Instructions|SpecialInstructions)$",
      value:
        "\\bai[- ]?(?:generated|created|art|image)\\b|generated (?:by|with|using) (?:an? )?ai\\b|made with (?:google )?ai\\b|" +
        "imagined with ai|created (?:by|with|using) (?:an? )?ai\\b|generative ai|synthetic media|\\bai\\s?art\\b",
    },
    removal: "list-item",
  },
];

export const BuiltinCategories = ["c2pa", "iptc-source", "gen-params", "generator", "ai-labels"] as const;
