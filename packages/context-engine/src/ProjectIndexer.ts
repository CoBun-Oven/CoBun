import { detectProject, type ProjectIndex } from "@cobun-oven/workspace";

/** Compatibility adapter for callers that await the workspace index. */
export class ProjectIndexer {
  constructor(private readonly cwd: string) {}

  public async index(): Promise<ProjectIndex> {
    return detectProject(this.cwd);
  }
}
