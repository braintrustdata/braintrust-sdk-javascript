import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { runGitCommand } from "./git-command";
import { getPastNAncestors } from "./gitutil";

vi.mock("./git-command", () => ({ runGitCommand: vi.fn() }));

async function createRepo(cwd: string, branch: string, remote: string) {
  await mkdir(cwd);
  const git = (args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  git(["init", "--initial-branch", branch]);
  for (const message of ["initial", "base", "eval"]) {
    git([
      "-c",
      "user.name=Braintrust Test",
      "-c",
      "user.email=braintrust@example.test",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=.git/hooks",
      "commit",
      "--allow-empty",
      "-m",
      message,
    ]);
  }
  git(["remote", "add", remote, cwd]);
  git(["update-ref", `refs/remotes/${remote}/${branch}`, "HEAD"]);
  return git(["rev-parse", "HEAD"]).trim();
}

test("selects comparison ancestors independently for each repository", async () => {
  const root = await mkdtemp(join(tmpdir(), "braintrust-git-repositories-"));
  const first = join(root, "first");
  const second = join(root, "second");
  let cwd = first;
  vi.mocked(runGitCommand).mockImplementation(async (args, options) =>
    execFileSync("git", args, {
      cwd: options?.cwd ?? cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );

  try {
    const firstHead = await createRepo(first, "main", "origin");
    const secondHead = await createRepo(second, "develop", "upstream");

    await expect(getPastNAncestors()).resolves.toEqual([firstHead]);
    cwd = second;
    await expect(getPastNAncestors()).resolves.toEqual([secondHead]);
    cwd = first;
    await expect(getPastNAncestors()).resolves.toEqual([firstHead]);
    await runGitCommand(["remote", "add", "review", first], { cwd: first });
    await runGitCommand(["update-ref", "refs/remotes/review/main", "HEAD~2"], {
      cwd: first,
    });
    const parent = (
      await runGitCommand(["rev-parse", "HEAD^"], { cwd: first })
    ).trim();
    await expect(getPastNAncestors(1000, "review")).resolves.toEqual([
      firstHead,
      parent,
    ]);
  } finally {
    vi.mocked(runGitCommand).mockReset();
    await rm(root, { recursive: true, force: true });
  }
});
