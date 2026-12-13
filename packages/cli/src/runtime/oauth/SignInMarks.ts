import { readFileSync } from "node:fs";

// Original marks from https://openai.com/brand/ (Blossom Black/White),
// https://huggingface.co/brand (hf-logo), and https://openrouter.ai/brand (Ink/Cloud glyphs).
const marks = {
  ChatGPT: ["openai.svg", "openai-dark.svg"],
  "Hugging Face": ["huggingface.svg"],
  OpenRouter: ["openrouter.svg", "openrouter-dark.svg"],
} as const;

export type SignInProvider = keyof typeof marks;
type Asset = (typeof marks)[SignInProvider][number] | "cobun.png";
const images = new Map<Asset, string>();

function imageSource(asset: Asset) {
  const existing = images.get(asset);
  if (existing) return existing;
  const type = asset === "cobun.png" ? "png" : "svg+xml";
  const bytes = readFileSync(new URL("./marks/" + asset, import.meta.url));
  const url = "data:image/" + type + ";base64," + bytes.toString("base64");
  images.set(asset, url);
  return url;
}

/** Keep the callback self-contained, even after the loopback listener closes. */
export function signInArtwork(provider: SignInProvider) {
  try {
    const [light, dark] = marks[provider];
    const source = dark
      ? `<source media="(prefers-color-scheme: dark)" srcset="${imageSource(dark)}">`
      : "";
    return `<div class="partners" aria-hidden="true">
      <div class="tile"><img class="app-icon" alt="" src="${imageSource("cobun.png")}"></div>
      <div class="join"><i></i><i></i><i></i>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <path d="M9 15l6-6M8 12l-2 2a4 4 0 0 0 6 6l3-3M16 12l2-2a4 4 0 0 0-6-6L9 7"/>
        </svg>
      </div>
      <picture class="tile ${light.slice(0, -4)}">${source}<img alt="" src="${
        imageSource(light)
      }"></picture>
    </div>`;
  } catch {
    // A missing installation asset must not interrupt the grant or its status text.
    return "";
  }
}
