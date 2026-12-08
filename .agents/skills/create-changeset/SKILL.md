---
name: create-changeset
description: Create or update Changesets for this repository with a Conventional Commit summary aligned verbatim to the pull request title. Use whenever asked to add, create, edit, or fix a changeset.
---

# Create a Changeset

CI requires a changeset when a pull request touches a publishable package (listed in `scripts/release/_shared.mjs`). When no release is intended, apply the `skip-changeset` label or put `#skip-changeset` in the PR title or body instead.

Inspect the diff to identify every publishable package affected and choose the appropriate semantic version bump for each package.
Create the changeset by writing a new Markdown file under `.changeset/` directly, with a short kebab-case filename such as `.changeset/fix-queued-login-race.md`.

```markdown
---
"braintrust": patch
"@braintrust/otel": minor
---

fix: Prevent conflicting queued logins from replacing active credentials
```

List each affected package by its `package.json` name with `major`, `minor`, or `patch`.

## Summary

The first non-empty line after the changeset frontmatter must follow Conventional Commits 1.0.0:

```text
<type>[optional scope][optional !]: <description>
```

Use `feat` for a feature and `fix` for a bug fix.
Other meaningful types such as `docs`, `test`, `refactor`, `build`, `ci`, and `chore` are allowed.
Use `!` immediately before the colon for a breaking change.

Check whether the current branch already has a pull request with:

```bash
gh pr view --json title --jq .title
```

If a pull request exists and its title is a valid, accurate Conventional Commit message, use that title verbatim as the changeset's first summary line.
If its title is not conventional or does not accurately describe the release, do not create a conflicting summary; explain what needs to change before continuing.

If no pull request exists, derive one concise Conventional Commit summary from the diff.
Use the exact same summary for every changeset created for the branch, and preserve it verbatim as the title when the pull request is later created.

Additional release-note detail may follow on later lines.
Do not put introductory prose, a Markdown heading, or a list marker before the Conventional Commit summary.

After creating or editing the changeset, run the same validation as CI's `changeset` job:

```bash
node scripts/release/validate-changesets.mjs
```
