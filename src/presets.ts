/** Choices shared by the terminal menu and the web interface. */

export interface FileTypePreset {
  id: string;
  label: string;
  hint?: string;
  include: string[];
}

export const FileTypePresets: FileTypePreset[] = [
  { id: "all", label: "All files", include: [] },
  {
    id: "images",
    label: "Photos and images",
    hint: "JPG, PNG, WebP, HEIC, AVIF, TIFF, DNG, GIF, SVG",
    include: ["*.jpg", "*.jpeg", "*.png", "*.webp", "*.heic", "*.heif", "*.avif", "*.tif", "*.tiff", "*.dng", "*.gif", "*.svg"],
  },
  {
    id: "videos",
    label: "Videos",
    hint: "MP4, MOV, MKV, WebM, AVI and more",
    include: ["*.mp4", "*.mov", "*.m4v", "*.mkv", "*.webm", "*.avi", "*.wmv", "*.asf", "*.flv", "*.mpg", "*.mpeg", "*.ts", "*.m2ts", "*.mts", "*.ogv"],
  },
  { id: "pdf", label: "PDF documents", include: ["*.pdf"] },
  {
    id: "documents",
    label: "Office documents, e-books and web pages",
    hint: "Word, Excel, PowerPoint, OpenDocument, EPUB, HTML",
    include: ["*.docx", "*.docm", "*.dotx", "*.xlsx", "*.xlsm", "*.xltx", "*.pptx", "*.pptm", "*.potx", "*.odt", "*.ods", "*.odp", "*.odg", "*.epub", "*.html", "*.htm"],
  },
  {
    id: "audio",
    label: "Audio",
    hint: "MP3, WAV, FLAC, Ogg, Opus, M4A, AIFF and more",
    include: ["*.mp3", "*.wav", "*.m4a", "*.m4b", "*.aac", "*.flac", "*.ogg", "*.oga", "*.opus", "*.aiff", "*.aif", "*.aifc", "*.wma", "*.wv"],
  },
  { id: "archives", label: "ZIP archives", hint: "checks the files inside", include: ["*.zip"] },
];

export interface CategoryInfo {
  id: string;
  label: string;
  hint: string;
}

export const CategoryInfos: CategoryInfo[] = [
  { id: "c2pa", label: "Content Credentials (C2PA)", hint: "provenance data from Adobe, OpenAI, Google and others" },
  { id: "iptc-source", label: "\"Made by AI\" source label", hint: "IPTC Digital Source Type" },
  { id: "gen-params", label: "Prompts and generator settings", hint: "Stable Diffusion, ComfyUI, NovelAI, Midjourney" },
  { id: "generator", label: "AI tool names", hint: "in Software and Creator fields, or named in captions" },
  { id: "ai-labels", label: "\"AI generated\" words", hint: "in captions, titles and keywords" },
  { id: "code-built", label: "Made by code libraries", hint: "charts, PDFs and images written by Python/JavaScript code, as AI chat tools do; low confidence" },
  { id: "office-build", label: "Office files built by a program", hint: "Word, Excel, PowerPoint files written by code, as AI chat tools do; low confidence" },
];
