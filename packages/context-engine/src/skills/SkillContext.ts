import type { CoBunConfig } from "@cobun-oven/config";
import { redactSecrets } from "@cobun-oven/shared";
import { discoverSkills } from "./SkillRegistry.js";
import { selectSkills, hasExplicitMarker, normalize } from "./selection.js";
import type { SkillCatalog, SkillDiagnostic, SkillSummary, ActiveSkill } from "./types.js";

const SKILLS_CACHE_TTL_MS = 30_000;

/** Cache discovery only. Activation and diagnostics are specific to the current query. */
export class SkillContext {
  private current?: { key: string; expires: number; pending: Promise<SkillCatalog> };
  constructor(
    private readonly cwd: string,
    private readonly discover = discoverSkills,
    private readonly now = Date.now,
  ) {}

  public invalidate(): void {
    this.current = undefined;
  }

  public async load(
    config: CoBunConfig,
    userQuery?: string,
    forcedSkills: readonly string[] = [],
    signal?: AbortSignal,
  ): Promise<{
    index: SkillSummary[];
    active: ActiveSkill[];
    diagnostics: SkillDiagnostic[];
  }> {
    signal?.throwIfAborted();
    const skillsConfig = config.skills;
    const directories = skillsConfig.directories;
    if (!skillsConfig.enabled || !directories?.length)
      return { index: [], active: [], diagnostics: [] };
    const key = JSON.stringify([directories, skillsConfig.maxSkillBytes, skillsConfig.disabled]);
    if (!this.current || this.current.key !== key || this.now() >= this.current.expires) {
      const pending = this.discover(this.cwd, structuredClone(skillsConfig));
      const entry = { pending, key, expires: Infinity };
      this.current = entry;
      void pending.then(() => {
        entry.expires = this.now() + SKILLS_CACHE_TTL_MS;
      }, () => {
        if (this.current === entry) this.current = undefined;
      });
    }
    const { skills, diagnostics } = await this.current.pending;
    signal?.throwIfAborted();
    const forcedQuery = forcedSkills.length
      ? `${userQuery || ""} ${forcedSkills.map((name) => `$${name}`).join(" ")}`
      : userQuery;
    return {
      // The always-in-context index advertises only enabled skills, and only
      // the fields the prompt renders — not byte accounting or UI metadata.
      index: skills
        .filter((skill) => !skill.disabled && skill.reviewStatus !== "draft")
        .map(({ name, description, path }) => ({
          name,
          description: redactSecrets(description),
          path,
        })),
      active: selectSkills(skills, forcedQuery, skillsConfig).map(skill => {
        const content = redactSecrets(skill.content);
        return {
          ...skill,
          content,
          description: redactSecrets(skill.description),
          loadedBytes: Buffer.byteLength(content),
        };
      }),
      diagnostics: [
        ...diagnostics.map(item => ({ ...item, message: redactSecrets(item.message) })),
        ...skills
          .filter(
            (skill) =>
              skill.reviewStatus === "draft"
              && hasExplicitMarker(normalize(forcedQuery || ""), skill.name),
          )
          .map((skill): SkillDiagnostic => ({
            path: skill.path,
            severity: "error",
            code: "review-required",
            message:
              `Skill "${skill.name}" is a draft. Review SKILL.md and approve policy.review_status in agents/openai.yaml before invocation.`,
          })),
      ],
    };
  }
}
