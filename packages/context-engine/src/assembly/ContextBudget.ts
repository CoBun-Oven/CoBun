import { jsonTokenWeight, fitJsonString } from "@cobun-oven/shared";
import type { ActiveSkill, ContextPack, SkillSummary } from "../types.js";

export interface ContextInputs {
  projectIndex: ContextPack["projectIndex"];
  projectInstructions: string;
  skillsIndex: SkillSummary[];
  activeSkills: ActiveSkill[];
  relevantFiles: ContextPack["relevantFiles"];
  codebaseContext?: string;
}

/** Account for JSON escaping as well as text. Never round a caller's limit upwards. */
export function contextLimit(requested = 128_000): number {
  if (!Number.isSafeInteger(requested) || requested < 1)
    throw RangeError("Context token budget must be a positive safe integer.");
  return requested;
}

const cost = (value: unknown) => Math.ceil(jsonTokenWeight(value) / 16);

function withContent(skill: ActiveSkill, content: string): ActiveSkill {
  return content === skill.content
    ? skill
    : {
      ...skill,
      content,
      loadedBytes: Buffer.byteLength(content),
      truncated: true,
      truncationReason: "context-budget",
    };
}

/**
 * Reserve project instructions and explicit Skills first. Optional evidence spends only the
 * remaining capacity. Per-field charges are rounded up and verified against the final projection.
 */
export function fitContext(
  inputs: ContextInputs,
  limit: number,
): ContextInputs & { tokenBudget: ContextPack["tokenBudget"] } {
  const max = contextLimit(limit);
  const finish = (pack: ContextInputs, usedEstimate = cost(pack)) => {
    if (usedEstimate > max)
      throw Error(
        `Context metadata requires ${usedEstimate} estimated tokens, exceeding the hard budget of ${max}.`,
      );
    return { ...pack, tokenBudget: { max, usedEstimate } };
  };
  const total = cost(inputs);
  if (total <= max) return finish(inputs, total);
  const explicit = inputs.activeSkills.filter(skill => skill.activation === "explicit");
  const pack: ContextInputs = {
    projectIndex: inputs.projectIndex,
    projectInstructions: "",
    activeSkills: explicit.map(skill => withContent(skill, "")),
    skillsIndex: [],
    relevantFiles: [],
  };
  if (cost(pack) > max * 0.4) {
    const profile = pack.projectIndex;
    pack.projectIndex = {
      ...profile,
      root: ".",
      entrypoints: profile.entrypoints.slice(0, 8),
      importantFiles: [],
      ignoredFiles: [],
    };
  }
  let remaining = max - cost(pack);
  if (remaining < 0) return finish(pack);
  // Leave room for the first relevant file even when rules alone would fill the window.
  const reserve = inputs.relevantFiles.length ? Math.min(384, Math.floor(remaining / 4)) : 0;
  const required = remaining - reserve;
  const instructionShare = explicit.length ? Math.floor(required / 2) : required;
  pack.projectInstructions = fitJsonString(inputs.projectInstructions, instructionShare);
  remaining -= cost(pack.projectInstructions) - cost("");
  for (const [index, skill] of explicit.entries()) {
    const allowance = Math.floor((remaining - reserve) / (explicit.length - index));
    const base = pack.activeSkills[index];
    const next = withContent(skill, fitJsonString(skill.content, allowance));
    const delta = cost(next) - cost(base) + 1;
    if (delta <= remaining) {
      pack.activeSkills[index] = next;
      remaining -= delta;
    }
  }
  if (pack.projectInstructions !== inputs.projectInstructions && remaining > reserve) {
    const text = fitJsonString(
      inputs.projectInstructions,
      remaining - reserve + cost(pack.projectInstructions) - 1,
    );
    if (text.length > pack.projectInstructions.length) pack.projectInstructions = text;
  }
  remaining = max - cost(pack);
  const take = (tokens: number) => {
    if (tokens > remaining) return false;
    remaining -= tokens;
    return true;
  };
  // Give files and retrieved evidence independent shares so a single minified line cannot starve the rest.
  const retrievalReserve = inputs.codebaseContext
    ? Math.min(cost({ codebaseContext: inputs.codebaseContext }) + 1, Math.floor(remaining / 3))
    : 0;
  remaining -= retrievalReserve;
  for (const [i, file] of inputs.relevantFiles.entries()) {
    const metadata = { ...file, excerpt: "" };
    const base = cost(metadata) + 1;
    if (base > remaining) continue;
    const shares = Math.min(4, inputs.relevantFiles.length - i);
    const excerpt = fitJsonString(file.excerpt ?? "", Math.floor((remaining - base) / shares));
    const entry = { ...file, excerpt };
    if (take(cost(entry) + 1)) pack.relevantFiles.push(entry);
  }
  remaining += retrievalReserve;
  if (inputs.codebaseContext) {
    const allowance = remaining - cost({ codebaseContext: "" }) - 1;
    const text = fitJsonString(inputs.codebaseContext, allowance);
    if (text && take(cost({ codebaseContext: text }) + 1)) pack.codebaseContext = text;
  }
  for (const skill of inputs.activeSkills) {
    if (skill.activation !== "auto") continue;
    const allowance = remaining - cost(withContent(skill, "")) - 2;
    if (allowance < 64) continue;
    const entry = withContent(skill, fitJsonString(skill.content, allowance));
    if (take(cost(entry) + 1)) pack.activeSkills.push(entry);
  }
  for (const item of inputs.skillsIndex) {
    if (take(cost(item) + 1)) pack.skillsIndex.push(item);
  }
  return finish(pack);
}
