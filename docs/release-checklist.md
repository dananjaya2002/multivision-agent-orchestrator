# Release checklist

- [ ] Review the exact source snapshot and npm preparation changes. Exclude historical logs, real configuration, credentials, local files, build output, and unrelated experiments.
- [ ] Verify the provenance and redistribution rights of all included assets and helpers. Remove or replace unverified material where feasible. Approve a project license and third-party notices.
- [ ] Verify the package manifest and archive inventory. Record the source revision and artifact checksum. Confirm the normal version command and diagnostic outputs in both delivery formats.
- [ ] Pass focused checks and CI on Windows and Ubuntu. Verify the setup shown in this repository in a clean Windows VM with synthetic data.
- [ ] Exercise hook execution and MCP connectivity separately. Verify cleanup removes only owned entries and preserves unrelated settings and projects. Document update and rollback limitations.
- [ ] Review the public-facing repository, docs, PRs, Actions logs, and artifacts. Obtain maintainer approval before changing visibility, tagging a release, or publishing to npm.

## Before making the existing repository public

- Audit the tracked source **and** every reachable branch, tag, pull request reference, commit author/committer address, and Actions log or artifact. A clean branch tip alone does not clear older copies.
- Keep any repository-specific privacy scan terms out of tracked files and public CI output. The generic package checks are a backstop, not a replacement for the private review.
- Prepare and validate a clean snapshot offline. Do not rewrite GitHub refs, delete PR history, or switch visibility without explicit owner approval. If an old GitHub reference or cached view can still show the original material, keep the repository private.

## Windows release boundary

The standalone EXE lifecycle and the Codex-only setup are separate from scheduled cleanup. Full CLI integration install and repair on a machine without the scheduled task remain out of scope until the required cleanup launcher has documented redistribution rights (or is replaced), is included in the package, and passes a Windows scheduler fixture and clean-machine acceptance. Do not add the omitted legacy files back just to make a test pass. Verify the exact npm archive separately before publication.

## Source and npm releases

The source manifest intentionally sets `private: true`. Keep that guard in place. Validate the exact distribution archive separately from the source checkout.

- [ ] Review PR descriptions, diffs, discussions, reviews, wiki pages and attachments alongside Git history. Recheck logs after the last CI run.
- [ ] If older copies contain private material, keep the original repository private. Prepare a separate reviewed snapshot with approved attribution and notices, excluding old refs and collaboration history. Obtain explicit approval before public distribution.
- [ ] Check the documented version and setup prompts in an isolated Windows environment. Record synthetic compatibility results separately from live coordinator and specialist acceptance.
