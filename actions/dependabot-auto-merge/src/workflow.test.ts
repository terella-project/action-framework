import { expect, test } from "bun:test";
import {
  createActionComposition,
  MockActionRuntime,
  runComposedAction,
} from "../../../src/index";
import { DependabotAutoMergeWorkflow } from "./workflow";

test("DependabotAutoMergeWorkflow enables auto-merge for minor updates", async () => {
  const mockRuntime = new MockActionRuntime();
  mockRuntime.inputs["dependency-group"] = "bun-minor-and-patch";
  mockRuntime.inputs["update-type"] = "version-update:semver-minor";
  mockRuntime.inputs["pr-url"] = "https://github.com/owner/repo/pull/5";

  const calls: { cmd: string; args: string[] }[] = [];

  const composition = createActionComposition(
    {
      githubContext: { repo: { owner: "owner", repo: "repo" } },
      dependencies: {
        createExecClient: () => ({
          exec: async (cmd: string, args?: string[]) => {
            calls.push({ cmd, args: args ?? [] });
            return 0;
          },
          getExecOutput: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
        }),
      },
    },
    { runtime: mockRuntime },
  );

  await runComposedAction(composition, DependabotAutoMergeWorkflow);

  expect(calls).toContainEqual({
    cmd: "gh",
    args: [
      "pr",
      "merge",
      "--auto",
      "--squash",
      "https://github.com/owner/repo/pull/5",
    ],
  });
});

test("DependabotAutoMergeWorkflow skips major updates", async () => {
  const mockRuntime = new MockActionRuntime();
  mockRuntime.inputs["dependency-group"] = "bun-major";
  mockRuntime.inputs["update-type"] = "version-update:semver-major";
  mockRuntime.inputs["pr-url"] = "https://github.com/owner/repo/pull/6";

  const calls: { cmd: string; args: string[] }[] = [];

  const composition = createActionComposition(
    {
      githubContext: { repo: { owner: "owner", repo: "repo" } },
      dependencies: {
        createExecClient: () => ({
          exec: async (cmd: string, args?: string[]) => {
            calls.push({ cmd, args: args ?? [] });
            return 0;
          },
          getExecOutput: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
        }),
      },
    },
    { runtime: mockRuntime },
  );

  await runComposedAction(composition, DependabotAutoMergeWorkflow);

  expect(calls).toEqual([]);
  expect(mockRuntime.logs).toContainEqual({
    level: "info",
    message: "Major update — auto-merge not enabled.",
  });
});

test("DependabotAutoMergeWorkflow skips when no PR URL", async () => {
  const mockRuntime = new MockActionRuntime();

  const composition = createActionComposition(
    {
      githubContext: { repo: { owner: "owner", repo: "repo" } },
      dependencies: {
        createExecClient: () => ({
          exec: async () => 0,
          getExecOutput: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
        }),
      },
    },
    { runtime: mockRuntime },
  );

  await runComposedAction(composition, DependabotAutoMergeWorkflow);
  expect(mockRuntime.logs).toContainEqual({
    level: "info",
    message: "No PR URL provided, skipping.",
  });
});

test("DependabotAutoMergeWorkflow resolves metadata from head-sha", async () => {
  const mockRuntime = new MockActionRuntime();
  mockRuntime.inputs["head-sha"] = "abc123";

  const previousRepo = process.env.GITHUB_REPOSITORY;
  process.env.GITHUB_REPOSITORY = "owner/repo";

  const calls: { cmd: string; args: string[] }[] = [];
  const outputs = new Map<string, string>([
    [
      "gh api repos/owner/repo/commits/abc123/pulls -H Accept: application/vnd.github+json --jq .[0] | {number, user: .user.login, html_url}",
      JSON.stringify({
        number: 35,
        user: "dependabot[bot]",
        html_url: "https://github.com/owner/repo/pull/35",
      }),
    ],
    [
      "gh api repos/owner/repo/commits/abc123 --jq .commit.message",
      [
        "deps(deps-dev): bump @types/node",
        "",
        "updated-dependencies:",
        '- dependency-name: "@types/node"',
        "  update-type: version-update:semver-patch",
        "  dependency-group: bun-minor-and-patch",
      ].join("\n"),
    ],
  ]);

  try {
    const composition = createActionComposition(
      {
        githubContext: { repo: { owner: "owner", repo: "repo" } },
        dependencies: {
          createExecClient: () => ({
            exec: async (cmd: string, args?: string[]) => {
              calls.push({ cmd, args: args ?? [] });
              return 0;
            },
            getExecOutput: async (cmd: string, args?: string[]) => {
              const key = `${cmd} ${(args ?? []).join(" ")}`;
              calls.push({ cmd, args: args ?? [] });
              return {
                exitCode: 0,
                stdout: outputs.get(key) ?? "",
                stderr: "",
              };
            },
          }),
        },
      },
      { runtime: mockRuntime },
    );

    await runComposedAction(composition, DependabotAutoMergeWorkflow);

    expect(calls).toContainEqual({
      cmd: "gh",
      args: [
        "pr",
        "merge",
        "--auto",
        "--squash",
        "https://github.com/owner/repo/pull/35",
      ],
    });
  } finally {
    if (previousRepo === undefined) {
      delete process.env.GITHUB_REPOSITORY;
    } else {
      process.env.GITHUB_REPOSITORY = previousRepo;
    }
  }
});

test("DependabotAutoMergeWorkflow skips non-dependabot head-sha PR", async () => {
  const mockRuntime = new MockActionRuntime();
  mockRuntime.inputs["head-sha"] = "def456";

  const previousRepo = process.env.GITHUB_REPOSITORY;
  process.env.GITHUB_REPOSITORY = "owner/repo";

  const calls: { cmd: string; args: string[] }[] = [];

  try {
    const composition = createActionComposition(
      {
        githubContext: { repo: { owner: "owner", repo: "repo" } },
        dependencies: {
          createExecClient: () => ({
            exec: async (cmd: string, args?: string[]) => {
              calls.push({ cmd, args: args ?? [] });
              return 0;
            },
            getExecOutput: async () => ({
              exitCode: 0,
              stdout: JSON.stringify({
                number: 9,
                user: "human",
                html_url: "https://github.com/owner/repo/pull/9",
              }),
              stderr: "",
            }),
          }),
        },
      },
      { runtime: mockRuntime },
    );

    await runComposedAction(composition, DependabotAutoMergeWorkflow);

    expect(calls.some((c) => c.args[0] === "merge")).toBe(false);
    expect(mockRuntime.logs).toContainEqual({
      level: "info",
      message: "PR #9 author is human, not dependabot; skipping.",
    });
  } finally {
    if (previousRepo === undefined) {
      delete process.env.GITHUB_REPOSITORY;
    } else {
      process.env.GITHUB_REPOSITORY = previousRepo;
    }
  }
});
