/** Deterministic, offline engravings keyed by canonical model identity. */
export function createArtwork() {
  // A model keeps its signature across routes. Billing variants share the same print.
  const artworks = new Map<string, { art: string; dye: string; seed: number }>();
  const palettes = new Map(Object.entries<[string, number]>({
    openai: ["orbit", 203],
    google: ["silk", 220],
    anthropic: ["fan", 20],
    meta: ["loop", 205],
    "meta-llama": ["loop", 205],
    qwen: ["fold", 262],
    deepseek: ["wave", 215],
    minimax: ["burst", 10],
    "z-ai": ["relief", 172],
    mistralai: ["steps", 24],
    moonshotai: ["orbit", 225],
    "x-ai": ["mesh", 206],
  }));
  function seedOf(value: string) {
    let h = 2166136261;
    for (const c of value) h = Math.imul(h ^ c.codePointAt(0)!, 16777619);
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
    return (h ^ (h >>> 15)) >>> 0;
  }
  function signature(id: string, source: string) {
    const raw = id.toLowerCase().replace(/:(batch|tee|free)$/, "");
    const model = raw.split("/").pop()!;
    const owner = raw.includes("/")
      ? raw.split("/")[0]
      : /^gpt-/.test(model)
      ? "openai"
      : /^gemini-/.test(model)
      ? "google"
      : /^claude-/.test(model)
      ? "anthropic"
      : /^deepseek-/.test(model)
      ? "deepseek"
      : source;
    return { owner, model, key: owner + "/" + model };
  }
  const motifs = [
    "loop",
    "fold",
    "silk",
    "wave",
    "orbit",
    "fan",
    "relief",
    "burst",
    "steps",
    "mesh",
  ];
  function printFor(id: string, source: string) {
    const { key, owner, model } = signature(id, source);
    const hit = artworks.get(key);
    if (hit) {
      artworks.delete(key);
      artworks.set(key, hit);
      return hit;
    }
    const base = seedOf(owner);
    let [style, hue] = palettes.get(owner)
      ?? [motifs[base % motifs.length], [16, 37, 153, 181, 205, 226, 263, 340][(base >>> 6) % 8]];
    const pro = /-pro\b/.test(model);
    if (owner === "openai") {
      if (model.includes("astra")) [style, hue] = ["orbit", pro ? 252 : 205];
      if (model.includes("sol")) [style, hue] = ["sun", pro ? 26 : 40];
      if (model.includes("terra")) [style, hue] = ["relief", pro ? 158 : 178];
      if (model.includes("cyber") || model.includes("codex")) [style, hue] = ["mesh", 210];
      if (model.includes("luna")) [style, hue] = ["loop", 245];
    }
    const seed = seedOf(key);
    let state = seed;
    const rand = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
    hue += Math.round(14 * rand() - 7);
    const sat = style === "mesh" ? 26 : style === "sun" ? 77 : 54;
    const dye = "hsl(" + hue + " " + sat + "% " + (hue < 60 ? 46 : 47) + "%)";
    const accent = "hsl(" + (hue + (style === "silk" ? 67 : style === "sun" ? -14 : 22)) + " "
      + (sat + 6) + "% 63%)";
    const x = 95 + rand() * 16, y = 59 + rand() * 20, spin = rand() * 26 - 13;
    const pi = Math.PI, { sin, cos } = Math;
    const series = (n: number, fn: (t: number, index: number) => string) =>
      Array.from({ length: n }, (_, i) => fn(i / (n - 1), i)).join("");
    const path = (d: string) => '<path d="' + d + '"/>';
    const group = (tr: string, body: string) => '<g transform="' + tr + '">' + body + "</g>";
    const dot = (cx: number, cy: number, r: number) =>
      '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="url(#pearl)" stroke="none"/>';
    const ellipse = (rx: number, ry: number, a: number) =>
      '<ellipse rx="' + rx + '" ry="' + ry + '" transform="rotate(' + a + ')"/>';
    const lines = 19 + Math.floor(rand() * 6);
    let ink = "";
    switch (style) {
      case "orbit": {
        const tilt = pro ? 27 + spin : [36, -12, -29][seedOf(key) % 3] + spin;
        const radius = pro ? 11 : 6 + seedOf(key) % 5;
        ink = series(lines, t => ellipse(54 + t * 17, 12 + 23 * t, tilt - 27 + 51 * t));
        if (pro) ink += series(9, t => ellipse(53 - 7 * t, 17 + 5 * t, tilt - 67 + t * 18));
        ink += dot(0, 0, radius) + dot(-33, -34, 2.6) + dot(19, -37, 1.7);
        ink += path("M-10 -45v8m-4 -4h8M-54 13v5m-2.5 -2.5h5");
        break;
      }
      case "sun": {
        const r = pro ? 19 : 14;
        ink = series(104, t => {
          const a = t * 2 * pi, l = r + 32 + 8 * cos(a * 3 + spin);
          return path(
            "M" + ((r + 3) * cos(a)) + " " + ((r + 3) * sin(a)) + " L" + (l * cos(a)) + " "
              + (l * sin(a)),
          );
        }) + ellipse(r + 1, r + 1, 0) + ellipse(38, 38, 0) + dot(0, 0, r);
        if (pro) ink += series(10, t => ellipse(57 + t * 26, 7 + 14 * t, -28 + spin + t * 12));
        else ink += ellipse(61, 61, 0) + dot(-37, -8, 3);
        break;
      }
      case "mesh":
        ink = group(
          "rotate(" + (-29 + spin) + ")",
          series(19, t => {
            const s = 140 * t - 70;
            return path(
              "M-79 " + s + " Q-8 " + (s - 63 * cos(t * pi)) + " 83 " + s + " M" + s + " -85 Q"
                + (s + 55 * cos(t * pi)) + " 0 " + s + " 76",
            );
          }),
        ) + dot(-10, -7, 3);
        break;
      case "fold":
        ink = series(lines, t => {
          const s = 37 + t * 28;
          return group(
            "rotate(" + (spin - 30 + 57 * t) + ")",
            path("M0 " + (-s) + " L" + s + " 8 0 " + (s * .68) + " " + (-s) + " 6Z"),
          );
        });
        break;
      case "loop":
        ink = group(
          "rotate(" + (-32 + spin) + ")",
          series(lines, t => {
            const a = 80 - t * 27, b = 17 + t * 34;
            return path(
              "M0 0 C" + a + " " + (-b) + " " + a + " " + b + " 0 0 S" + (-a) + " " + b + " 0 0",
            );
          }),
        );
        break;
      case "silk":
        ink = series(
          lines + 5,
          t =>
            path(
              "M-116 " + (32 + 40 * t) + " C-12 " + (55 - 118 * t) + " -22 " + (-90 + 159 * t)
                + " 65 " + (-57 + 53 * t),
            ),
        );
        ink += series(9, t => path("M-61 58 Q-14 " + (-55 + t * 77) + " 67 " + (-74 + 13 * t)));
        break;
      case "wave":
        ink = series(
          lines + 4,
          t =>
            path(
              "M-124 " + (32 + 38 * t) + " C-13 " + (66 + 25 * t) + " -51 " + (-104 + 101 * t)
                + " 70 " + (-24 + 56 * t),
            ),
        );
        break;
      case "burst":
        ink = series(68, t => {
          const a = t * pi * 2;
          return path(
            "M" + (8 * cos(a)) + " " + (8 * sin(a)) + " Q" + (38 * cos(a + .65)) + " "
              + (38 * sin(a + .65)) + " " + (76 * cos(a + .26)) + " " + (76 * sin(a + .26)),
          );
        }) + dot(0, 0, 5);
        break;
      case "fan":
        ink = series(
          lines + 4,
          t =>
            path(
              "M-28 63 Q" + (-116 + 179 * t) + " " + (-37 - 40 * sin(t * pi)) + " "
                + (-46 + 133 * t) + " " + (-23 - 26 * t),
            ),
        );
        break;
      case "steps":
        ink = series(
          17,
          t =>
            path(
              "M" + (-116 + t * 83) + " " + (41 + t * 18)
                + " h30v-21h21v-21h21v-21h21v-21h21v-21h21",
            ),
        );
        break;
      case "relief":
        ink = series(lines, t => {
          const r = 8 + 69 * t;
          return path(
            "M" + series(69, u => {
              const a = 2 * pi * u, b = r * (1 + .13 * cos(4 * a + t * 3) + .1 * sin(3 * a + spin));
              return b * cos(a) + " " + (.82 * b * sin(a)) + " ";
            }) + "Z",
          );
        });
        break;
    }
    const svg = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 104"><defs>'
      + '<linearGradient id="ink" x1="0" y1="0" x2="1" y2="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(-50 -45) scale(84)"><stop stop-color="'
      + accent + '"/><stop offset=".62" stop-color="' + dye + '"/><stop offset="1" stop-color="'
      + accent + '"/></linearGradient>'
      + '<radialGradient id="pearl" cx=".3" cy=".22" r=".82"><stop stop-color="white"/><stop offset=".48" stop-color="'
      + accent + '"/><stop offset="1" stop-color="' + dye + '"/></radialGradient></defs>'
      + '<g transform="translate(' + x + " " + (style === "orbit" ? y - 5 : y) + ") rotate(" + spin
      + ')" stroke="url(#ink)" stroke-width=".72" fill="none">' + ink + "</g></svg>").replace(
        /-?\d+\.\d{3,}/g,
        n => String(+Number(n).toFixed(1)),
      );
    const print = { seed, dye, art: 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")' };
    artworks.set(key, print);
    if (artworks.size > 72) artworks.delete(artworks.keys().next().value!);
    return print;
  }
  return { signature, printFor };
}
