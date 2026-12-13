# CoBun documentation

CoBun keeps the product overview short and reveals detail by audience and task.

## Use CoBun

- [Repository overview](../README.md): product positioning, three-minute start,
  capabilities, and the shortest route to each document.
- [User guide](USER_GUIDE.md): projects and chats, providers, models, Web UI,
  slash commands, context, safety, automation, cleanup, and troubleshooting.
- [Upgrade to 2.0](UPGRADING_2.0.md): Node.js and Zod compatibility, shared
  budgets, extension restrictions, edit review, and recovery boundaries.
- [Security policy](../SECURITY.md): supported versions and private
  vulnerability reporting.
- [Changelog](../CHANGELOG.md): user-visible changes by release.
- [Extension manifest v1](EXTENSIONS.md): validated metadata, permissions,
  compatibility, contributions, and current loading limits.
- [Agent Profiles](AGENT_PROFILES.md): schema, discovery precedence, safety
  rules, and one-shot/multi-agent usage.

For the authoritative command surface, run `cobun --help` or
`cobun <command> --help`; this prevents static reference pages from drifting
from the installed version.

## Maintain CoBun

- [Backend acceptance](BACKEND_ACCEPTANCE.md) defines repeatable checks for task completion, recovery, cost and stability.

- [Maintainer guide](MAINTAINER_GUIDE.md): ownership, change locations, safety
  invariants, verification, release flow, and troubleshooting.
- [Retrieval performance baseline](PERFORMANCE_BASELINE_2026-12-10.md): measured
  small/medium/large workspace indexing, unchanged refresh, single-file edit,
  Top-5 query latency, recall, memory, disk, and lock-abort latency.
- [Architecture map](ARCHITECTURE.md): dependency direction, turn lifecycle,
  trust boundaries, persistence, retrieval, and review neighborhoods.
- [DeepSeek adaptation](DEEPSEEK_ADAPTATION.md): supported model protocols,
  provider-specific request behavior, reasoning, tools, images, and checks.
- [Commercial release checklist](COMMERCIAL_RELEASE_CHECKLIST.md): automated
  gates, platform/provider smoke tests, and decisions required before sale.
- [Commercial decisions](COMMERCIAL_DECISIONS.md): legal, privacy, distribution,
  support, incident-response, and branding owner decisions.
- [Security threat model](SECURITY_THREAT_MODEL.md): trust boundaries,
  sandboxing, redaction, and threat mitigations.
- [Workflow and Skill execution contract](workflow-skill-design.md): staged
  workflows, dependency validation, and Skill boundaries.
- [Third-party notices](../THIRD_PARTY_NOTICES.md): generated production
  dependency license inventory.
- [Agent guidelines](../AGENTS.md): required code, UX, security, and test
  standards for automated changes.

## Implementation maps

These notes live beside the code they describe:

- [Runtime command handlers](../packages/cli/src/runtime/commands/README.md)
- [Full-screen TUI](../packages/cli/src/tui/README.md)
- [Web UI runtime](../packages/cli/src/runtime/webui/README.md)
- [Agent runtime](../packages/core/src/agent/README.md)
