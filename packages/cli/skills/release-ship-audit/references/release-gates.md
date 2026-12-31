# Release Preflight Gates

## Gate 1 — Version & Legal Consistency

- Confirm `version` matches across all published workspace `package.json` manifests, editor extensions, and native bundle metadata.
- Confirm `LICENSE`, `README.md`, and third-party attribution files match across root and sub-packages.
- Check that no runtime source hard-codes an outdated version literal.

## Gate 2 — Build, Test & Security Verification

- Run format check, linter, and full TypeScript / compiler build on clean artifacts.
- Run unit, security boundary, and smoke test suites against the built binary or bundle (`--version`, `--help`, minimal smoke workflow).

## Gate 3 — Artifact Payload & Rollback Readiness

- Inspect dry-run package file list and total unpacked byte size.
- Reject any `.env*`, `*.pem`, `*.key`, `*.log`, `*.map`, `coverage/`, `test-results/`, or unredacted fixture files.
- Document the previous known-good tag/version and exact rollback steps (dist-tag revert, release draft revert, or binary rollback) before publishing.
