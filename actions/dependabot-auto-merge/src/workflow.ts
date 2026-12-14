import {
  ACTION_COMPONENTS,
  type ActionRuntime,
  type ExecClient,
  Inject,
  InjectableWorkflow,
} from "../../../src/index";

interface ResolvedPr {
  prUrl: string;
  dependencyGroup: string;
  updateType: string;
}

/**
 * Dependabot auto-merge action.
 *
 * Enables auto-merge for non-major Dependabot updates. Can take explicit
 * metadata inputs, or resolve them from a PR head SHA (workflow_run path).
 */
@InjectableWorkflow()
export class DependabotAutoMergeWorkflow {
  constructor(
    @Inject(ACTION_COMPONENTS.actionRuntime)
    private readonly runtime: ActionRuntime,
    @Inject(ACTION_COMPONENTS.mainDependencies)
    private readonly deps: { createExecClient: () => ExecClient },
  ) {}

  async run(): Promise<void> {
    const exec = this.deps.createExecClient();
    let dependencyGroup = this.runtime.getInput("dependency-group");
    let updateType = this.runtime.getInput("update-type");
    let prUrl = this.runtime.getInput("pr-url");
    const headSha = this.runtime.getInput("head-sha");

    if (!prUrl && headSha) {
      const resolved = await this.resolveFromHeadSha(exec, headSha);
      if (!resolved) {
        return;
      }
      prUrl = resolved.prUrl;
      if (!dependencyGroup) dependencyGroup = resolved.dependencyGroup;
      if (!updateType) updateType = resolved.updateType;
    }

    if (!prUrl) {
      this.runtime.info("No PR URL provided, skipping.");
      return;
    }

    const isMajor =
      updateType === "version-update:semver-major" ||
      dependencyGroup === "bun-major";

    if (isMajor) {
      this.runtime.info("Major update — auto-merge not enabled.");
      return;
    }

    this.runtime.info(`Enabling auto-merge for ${prUrl}...`);
    await exec.exec("gh", ["pr", "merge", "--auto", "--squash", prUrl]);
    this.runtime.info("Auto-merge enabled.");
  }

  private async resolveFromHeadSha(
    exec: ExecClient,
    headSha: string,
  ): Promise<ResolvedPr | null> {
    const repo = process.env.GITHUB_REPOSITORY ?? "";
    if (!repo) {
      this.runtime.setFailed("GITHUB_REPOSITORY not set");
      return null;
    }

    const prsResult = await exec.getExecOutput("gh", [
      "api",
      `repos/${repo}/commits/${headSha}/pulls`,
      "-H",
      "Accept: application/vnd.github+json",
      "--jq",
      ".[0] | {number, user: .user.login, html_url}",
    ]);
    const prLine = prsResult.stdout.trim();
    if (!prLine || prLine === "null") {
      this.runtime.info(`No PR found for ${headSha}; skipping.`);
      return null;
    }

    let pr: { number?: number; user?: string; html_url?: string };
    try {
      pr = JSON.parse(prLine) as {
        number?: number;
        user?: string;
        html_url?: string;
      };
    } catch {
      this.runtime.info(`Could not parse PR for ${headSha}; skipping.`);
      return null;
    }

    if (pr.user !== "dependabot[bot]" || !pr.html_url) {
      this.runtime.info(
        `PR #${pr.number ?? "?"} author is ${pr.user ?? "unknown"}, not dependabot; skipping.`,
      );
      return null;
    }

    const commitResult = await exec.getExecOutput("gh", [
      "api",
      `repos/${repo}/commits/${headSha}`,
      "--jq",
      ".commit.message",
    ]);
    const message = commitResult.stdout;
    const { dependencyGroup, updateType } = this.parseDependabotMetadata(message);

    return {
      prUrl: pr.html_url,
      dependencyGroup,
      updateType,
    };
  }

  private parseDependabotMetadata(message: string): {
    dependencyGroup: string;
    updateType: string;
  } {
    const groups = [
      ...message.matchAll(/^\s*dependency-group:\s*(.+)$/gm),
    ].map((m) => (m[1] ?? "").trim());
    const updateTypes = [
      ...message.matchAll(/^\s*update-type:\s*(.+)$/gm),
    ].map((m) => (m[1] ?? "").trim());

    const dependencyGroup = groups.includes("bun-major")
      ? "bun-major"
      : (groups[0] ?? "");
    const updateType = updateTypes.includes("version-update:semver-major")
      ? "version-update:semver-major"
      : (updateTypes[0] ?? "");

    return { dependencyGroup, updateType };
  }
}
