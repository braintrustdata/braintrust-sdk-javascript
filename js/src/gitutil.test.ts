import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { runGitCommand } from "./git-command";
import { getPastNAncestors, getRepoInfo } from "./gitutil";

vi.mock("./git-command", () => ({ runGitCommand: vi.fn() }));

test("reports staged changes in eval repository metadata", async () => {
  const repo = await mkdtemp(join(tmpdir(), "braintrust-git-metadata-"));
  const runGit = async (args: string[]) =>
    execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  vi.mocked(runGitCommand).mockImplementation(runGit);

  try {
    await runGit(["init", "--initial-branch=main"]);
    await runGit(["config", "user.name", "Braintrust Test"]);
    await runGit(["config", "user.email", "braintrust@example.test"]);
    await runGit(["config", "commit.gpgsign", "false"]);
    await runGit(["config", "core.hooksPath", ".git/hooks"]);
    await writeFile(join(repo, "eval.txt"), "first\n");
    await runGit(["add", "eval.txt"]);
    await runGit(["commit", "-m", "first"]);
    await writeFile(join(repo, "eval.txt"), "recorded\n");
    await runGit(["add", "eval.txt"]);
    await runGit(["commit", "-m", "recorded"]);
    await runGit(["-c", "tag.gpgsign=false", "tag", "recorded"]);
    await runGit(["remote", "add", "origin", repo]);
    await runGit(["update-ref", "refs/remotes/origin/main", "HEAD"]);

    const head = (await runGit(["rev-parse", "HEAD"])).trim();
    await writeFile(join(repo, "untracked.txt"), "ignored\n");
    await expect(getRepoInfo({ collect: "all" })).resolves.toMatchObject({
      dirty: false,
    });
    await expect(getPastNAncestors()).resolves.toEqual([head]);

    await writeFile(join(repo, "eval.txt"), "staged\n");
    await runGit(["add", "eval.txt"]);

    await expect(getRepoInfo({ collect: "all" })).resolves.toMatchObject({
      dirty: true,
      git_diff: expect.stringContaining("+staged"),
    });
    await expect(getPastNAncestors()).resolves.toEqual([]);
  } finally {
    vi.mocked(runGitCommand).mockReset();
    await rm(repo, { recursive: true, force: true });
  }
});
