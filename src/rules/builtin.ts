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

/**
 * Generation parameters in free text. One marker alone is not enough where
 * ordinary text could contain it ("Steps: 3" in a recipe), so A1111 text needs
 * "Steps:" plus Sampler/CFG scale/Seed, and JSON needs a prompt key plus a
 * sampler-type key. "Negative prompt:", ComfyUI class_type/KSampler and a
 * Midjourney "Job ID: <uuid>" are distinctive on their own.
 */
/**
 * Product names that are unambiguous in free text (titles, captions, artist).
 * Single words that are also ordinary words or names (Sora, Firefly, Gemini,
 * Imagen, Suno, Grok, Kling, ...) only count in software-type fields.
 */
export const AiProductMentionPattern = [
  "midjourney",
  "dall[-·.]?e(?:\\s?[23])?\\b",
  "\\bchat\\s?gpt\\b",
  "\\bopenai\\b",
  "openai sora",
  "stable[\\s_-]?diffusion",
  "\\bsdxl\\b",
  "stability\\.ai",
  "dreamstudio",
  "automatic1111",
  "comfyui",
  "invoke\\s?ai",
  "novel\\s?ai",
  "adobe firefly",
  "google imagen",
  "imagen\\s?[2-9]\\b",
  "google gemini",
  "gemini (?:ai|image|\\d)",
  "made with google ai",
  "google veo",
  "leonardo\\.ai",
  "ideogram",
  "flux\\.1",
  "black forest labs",
  "runway\\s?ml",
  "runway gen-?\\d",
  "pika labs",
  "kling ai",
  "luma ai",
  "bing image creator",
  "image creator from (?:microsoft|designer)",
  "microsoft designer",
  "copilot designer",
  "grok imagine",
  "meta ai",
  "imagined with ai",
  "nightcafe",
  "craiyon",
  "playground\\s?ai",
  "suno ai",
  "suno v\\d",
  "udio ai",
  "elevenlabs",
].join("|");

const ParamSignature =
  "^(?:" +
  [
    // AUTOMATIC1111 / Forge / Fooocus "parameters" text
    "(?=[\\s\\S]*\\bSteps:\\s*\\d)(?=[\\s\\S]*\\b(?:Sampler|CFG scale|Seed|Model hash):\\s*\\S)",
    "(?=[\\s\\S]*\\bNegative prompt:)",
    // ComfyUI prompt/workflow JSON
    "(?=[\\s\\S]*\"class_type\"\\s*:)",
    "(?=[\\s\\S]*\"KSampler)",
    // NovelAI / InvokeAI / other JSON
    "(?=[\\s\\S]*\"(?:prompt|positive_prompt|negative_prompt)\"\\s*:)(?=[\\s\\S]*\"(?:sampler|scheduler|cfg_scale|steps|seed|noise_schedule|scale)\"\\s*:)",
    // Midjourney: "... --v 6.1 Job ID: 1a2b3c4d-..."
    "(?=[\\s\\S]*\\bJob ID:\\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})",
  ].join("|") +
  ")";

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
      group: "^(?!XMP:XMP-dc$)", // XMP-dc:Creator is a person, not a program
      tag:
        "^(Software|CreatorTool|Producer|Creator|Encoder|EncodedBy|EncoderSettings|Make|Model|" +
        "HistorySoftwareAgent|Generator|Application|AppVersion|ClaimGenerator)$",
      value: AiGeneratorPattern,
    },
    removal: "tag",
  },
  {
    id: "generator-mention",
    category: "generator",
    description: "Caption, title or credit names an AI generator",
    confidence: "low",
    match: {
      tag:
        "^(Artist|Author|Creator|Credit|Source|Comment|UserComment|ImageDescription|Description|Caption-Abstract|" +
        "Headline|Title|XPTitle|XPComment|XPAuthor|Copyright|Rights|Contributor|Publisher)$",
      value: AiProductMentionPattern,
    },
    removal: "tag",
  },
  {
    id: "gen-params-novelai-text",
    category: "gen-params",
    description: "Plain-text prompt that NovelAI stores in Description/Title",
    confidence: "high",
    match: { group: "^PNG:", tag: "^(Description|Title)$" },
    when: { group: "^PNG:", tag: "^(Software|Source)$", value: "novel\\s?ai" },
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
  {
    id: "code-library",
    category: "code-built",
    description:
      "Made by a Python/JavaScript library that AI chat tools use to write charts, PDFs, images and Office files " +
      "(Matplotlib, ReportLab, Plotly, python-docx, ...). Scientists and scripts use them too",
    confidence: "low",
    match: {
      // Software fields only: several library names are also ordinary words ("pillow", "playwright").
      tag: "^(Software|Producer|Creator|CreatorTool|Generator|Application|HistorySoftwareAgent)$",
      value:
        "\\b(?:matplotlib|reportlab|plotly|kaleido|bokeh|seaborn|altair|vega(?:-lite)?|ggplot2?|" +
        "fpdf2?|pyfpdf|pypdf2?|pikepdf|pdfkit|jspdf|pdf-lib|pdfmake|weasyprint|xhtml2pdf|" +
        "headlesschrome|puppeteer|playwright|pillow|python imaging library|imageio|opencv|scikit-image|" +
        "python-docx|python-pptx|openpyxl|xlsxwriter|pptxgenjs)\\b",
    },
    removal: "tag",
  },
  {
    id: "code-library-server",
    category: "code-built",
    description:
      "Made by a server-side document or image generator (iText, TCPDF, mPDF, PDFsharp, ...), as used for invoices, " +
      "statements and web exports. Rarely AI, but written by code rather than a person's app",
    confidence: "low",
    match: {
      tag: "^(Software|Producer|Creator|CreatorTool|Generator|Application|HistorySoftwareAgent)$",
      value: "\\b(?:itext|tcpdf|mpdf|dompdf|pdfsharp|prawn|questpdf|apache fop|wkhtmltopdf|phantomjs|libvips|sharp \\(libvips\\))\\b",
    },
    removal: "tag",
  },
  {
    id: "code-library-comment",
    category: "code-built",
    description: "Comment left by an image or chart library (PHP GD, Matplotlib, ...)",
    confidence: "low",
    match: { tag: "^Comment$", value: "CREATOR: gd-jpeg|^(?:created|generated) (?:with|by) (?:matplotlib|reportlab|plotly|bokeh)\\b" },
    removal: "tag",
  },
  {
    id: "office-built-by-program",
    category: "office-build",
    description:
      "Office file built or re-packed by a program (as AI chat tools do), not saved by an office app. " +
      "Report exports and other code produce such files too",
    confidence: "low",
    // Checked by reading the file's ZIP structure (src/office.ts), not by tag matching.
    match: { tag: "(?!)" },
    removal: "none",
    detector: "office-structure",
  },
];

export const BuiltinCategories = ["c2pa", "iptc-source", "gen-params", "generator", "ai-labels", "code-built", "office-build"] as const;
