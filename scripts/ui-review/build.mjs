import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";

const version = z.string().regex(/^\d+\.\d+\.\d+$/);
const build = z.object({ version, run: z.string().regex(/^\d+$/) });
const archive = z.array(build).max(6);
const frames = z.array(z.number().int().min(0).max(10000)).min(4).max(65);
const hosts = ["mac", "windows", "linux"];
const files = ["chat", "models", "task", "tools", "settings"].flatMap(page =>
  ["light", "dark"].map(theme => page + "-" + theme + ".png")
);

/** Retain the latest six stable builds. Rerunning one version replaces its entry. */
export function versions(previous, current) {
  const item = build.parse(current);
  return [item, ...archive.parse(previous).filter(x => x.version !== item.version)]
    .sort((a, b) => b.version.localeCompare(a.version, "en", { numeric: true })).slice(0, 6);
}

/** Use real elapsed times rather than stretching slow or dropped frames. */
export function timeline(input) {
  const times = frames.parse(input);
  const lines = times.map((time, i) => {
    const duration = i === times.length - 1 ? 450 : times[i + 1] - time;
    if (duration <= 0) throw Error("Non-monotonic frame time");
    return "file '" + i + ".png'\nduration " + duration / 1000;
  });
  return lines.join("\n") + "\nfile '" + (times.length - 1) + ".png'\n";
}

function validate(name, bytes) {
  if (name.endsWith(".png")) {
    if (
      bytes.length < 8192 || bytes.toString("hex", 0, 8) !== "89504e470d0a1a0a"
      || bytes.readUInt32BE(16) !== 1200 || bytes.readUInt32BE(20) !== 780
    ) throw Error("Unexpected capture: " + name);
  } else if (bytes.length < 8192 || bytes.toString("ascii", 4, 8) !== "ftyp")
    throw Error("Invalid clip");
}

function encode(source, target) {
  const cwd = resolve(source, "motion");
  writeFileSync(
    join(cwd, "frames.txt"),
    timeline(JSON.parse(readFileSync(join(cwd, "times.json"), "utf8"))),
  );
  execFileSync(process.env.FFMPEG ?? "ffmpeg", [
    "-v",
    "error",
    "-y",
    "-f",
    "concat",
    "-safe",
    "1",
    "-i",
    "frames.txt",
    "-fps_mode",
    "vfr",
    "-c:v",
    "libx264",
    "-crf",
    "17",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    resolve(target),
  ], { cwd });
}

async function previous(path, json = false, initial = false) {
  const response = await fetch("https://cobun-oven.github.io/CoBun/" + path, { redirect: "error" });
  if (response.status === 404 && json && initial) return [];
  if (!response.ok) throw Error("Cannot restore " + path + " (" + response.status + ")");
  return json ? response.json() : Buffer.from(await response.arrayBuffer());
}

async function assemble() {
  const current = build.parse({
    version: JSON.parse(readFileSync("packages/cli/package.json", "utf8")).version,
    run: process.env.GITHUB_RUN_ID,
  });
  if (
    process.env.GITHUB_EVENT_NAME === "release"
    && process.env.GITHUB_REF_NAME !== "cobun-v" + current.version
  ) throw Error("Tag and package version differ");
  const history = versions(
    process.env.RESTORE_PREVIEWS === "true"
      ? await previous("versions.json", true, current.version === "3.5.7")
      : [],
    current,
  );
  if (history[0].version !== current.version)
    throw Error("Refusing to roll back the latest preview");
  const site = "output/site";
  if (existsSync(site)) throw Error("Build into a fresh output/site directory");
  mkdirSync(site, { recursive: true });
  // Only validated numeric versions and run IDs go into the offline manifest.
  const html = readFileSync("scripts/ui-review/site/index.html", "utf8").replace(
    "<!-- bakery -->",
    readFileSync("scripts/ui-review/site/bakery.svg", "utf8"),
  );
  writeFileSync(
    join(site, "index.html"),
    html.replace('id="builds">', 'id="builds">' + JSON.stringify(history)),
  );
  for (const name of ["style.css", "review.js"])
    copyFileSync(join("scripts/ui-review/site", name), join(site, name));
  copyFileSync("packages/cli/src/runtime/oauth/marks/cobun.png", join(site, "cobun.png"));
  for (const item of history) {
    for (const host of hosts) {
      const relative = "screens/" + item.version + "/" + host;
      const destination = join(site, relative);
      mkdirSync(destination, { recursive: true });
      const source = join("output/assets", host);
      if (item.version === current.version) encode(source, join(source, "motion.mp4"));
      await Promise.all([...files, "motion.mp4"].map(async name => {
        const bytes = item.version === current.version
          ? readFileSync(join(source, name))
          : await previous(relative + "/" + name);
        validate(name, bytes);
        writeFileSync(join(destination, name), bytes);
      }));
      for (const page of ["chat", "models", "task", "tools", "settings"]) {
        if (
          readFileSync(join(destination, page + "-light.png")).equals(
            readFileSync(join(destination, page + "-dark.png")),
          )
        ) throw Error("No theme difference for " + page);
      }
    }
  }
  writeFileSync(join(site, "versions.json"), JSON.stringify(history));
}
if (import.meta.main) await assemble();
