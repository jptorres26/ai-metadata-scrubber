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
    hint: "JPG, PNG, WebP, HEIC, AVIF, TIFF, DNG, GIF",
    include: ["*.jpg", "*.jpeg", "*.png", "*.webp", "*.heic", "*.heif", "*.avif", "*.tif", "*.tiff", "*.dng", "*.gif"],
  },
  { id: "videos", label: "Videos", hint: "MP4, MOV, M4V", include: ["*.mp4", "*.mov", "*.m4v"] },
  { id: "pdf", label: "PDF documents", include: ["*.pdf"] },
  { id: "audio", label: "Audio", hint: "check only for most formats", include: ["*.mp3", "*.wav", "*.m4a", "*.flac", "*.ogg"] },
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
