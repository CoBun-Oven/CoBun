---
name: release-ship-audit
description: Audit a software project for release readiness across version parity, build and test gates, tarball/installer contents, license notices, changelog accuracy, and rollback safety. Use when explicitly invoked via $release-ship-audit or /release-audit for 发版审计、发布前检查、release readiness audit、npm pack check、or tag preflight.
---

# Release Ship Audit

Run an evidence-backed preflight audit before tagging, packaging, or publishing a release.

## Workflow

1. **Keep the audit non-destructive by default**: Inspect working-tree cleanliness, manifests, build outputs, and dry-run package contents without creating tags, pushing commits, or publishing to registries unless the user explicitly authorizes publication.
2. **Execute the preflight gates**: Follow [references/release-gates.md](references/release-gates.md) via `skill://release-ship-audit/references/release-gates.md`:
   - **Worktree & branch hygiene**: Check `git status --short`, current branch, unpushed commits, and existing tags.
   - **Version & metadata parity**: Verify identical version strings, license headers, and third-party notices across root, workspace packages, desktop/mobile plists, and lockfiles.
   - **Quality & verification gates**: Run or inspect the project's lint, typecheck, unit/integration test, and production build commands; report exact commands run and exit codes.
   - **Artifact & tarball inspection**: Run `npm pack --dry-run` (or platform installer dry-run) to confirm required entrypoints/assets are present, unpacked size is within budget, and zero `.env`, source maps, test fixtures, or credentials leak into the artifact.
3. **Deliver a Go / No-Go Release Dossier**:
   - Summarize verdict (`READY`, `READY WITH NOTES`, or `BLOCKED`).
   - List every checked gate with concrete evidence.
   - Provide exact release and rollback commands for human sign-off.
