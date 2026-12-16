# CoBun 2.0 upgrade guide

Version 2.0 adds named missions to Task and the CLI. Ordinary chats, existing projects and the original `--multi` workflow remain available.

## Try 2.0 locally

Use the [desktop downloads](../README.md#get-started) or install the CLI in a separate folder with Node.js 24 or 26.

```sh
npm install --prefix "$HOME/cobun-trial" @cobun-oven/cobun@2.0.0
"$HOME/cobun-trial/node_modules/.bin/cobun" --version
```

On Apple silicon with macOS 26 or later, quit any existing instance and open the verified disk image. This build has no Apple notarization. Keep the existing installation until you have checked the new version. The desktop and CLI use the same project state. Back up your project and profile before switching versions. Avoid opening a project with both versions at once. An older writer may drop new metadata such as expiration dates and mission receipts.

## Start a mission

Use a Git project with a committed baseline and trusted executable checks. Review the commands in the project first. A file list alone cannot validate behavior. For a Node project with an existing test suite, a minimal `.cobun/verification.json` might contain the following.

```json
{
  "suites": { "tests": "node --test" }
}
```

The active profile must allow verification. CoBun can also use configured test commands when automatic repair and project executable trust are enabled. It checks these prerequisites before dispatching a named mission.

In Task, send `/mission cart --pause-after-stage 1 Update the cart API and migrate the checkout caller`. In the same conversation, send the same request without the pause flag to continue. Choose a short, non-secret name. Names are scoped to the project and conversation. CLI missions have their own namespace in the project.

```sh
goal="Update the cart API and migrate the checkout caller"
cobun --mission cart --pause-after-stage 1 "$goal"
cobun runs inspect @cart
cobun --mission cart "$goal"
cobun runs verify @cart --json
```

Omit the pause flag on the first invocation to run through all stages. The planner can assign up to four disjoint tasks and specify prerequisites. Each mission requires a valid structured plan. If the first plan is malformed and automatic repair is enabled, CoBun can try once more with the unused planning budget before starting any writer. Independent writers use isolated worktrees. A paused mission keeps its checked stage and cumulative usage. CoBun verifies the original request, project memory, policy, budget, Git destination, files and staged work before continuing. It refuses duplicate starts and completed names. Use a new name for new work.

A stage is consumed before the next dispatch. An interruption during an action can leave no safe boundary. Inspect the run and any preserved worktrees before deciding how to proceed. CoBun does not execute while the computer is off or repeat an uncertain operation on restart.

## Check a delivery

Use `cobun runs list` to find the run ID, including for a desktop mission. `cobun runs inspect <run-id> --json` shows child runs, the reviewed workspace digest, attempt count and number of changed files for completed missions.

`cobun runs verify <run-id>` compares the current workspace with the reviewed snapshot. Exit code zero indicates a match. The comparison covers Git-visible files, including untracked files, excluding project state under `.cobun`. An unrelated edit can cause a mismatch. This local comparison does not rerun tests or authenticate a receipt. Ignored build artifacts, external services and environment changes require separate checks.

## Manage memory and review

```text
/memory set preference language Use Simplified Chinese
/memory set decision ui Preserve the current layout
/memory set fact test-runner Use node --test
/memory set temporary migration 2h Leave the schema unchanged
```

Reuse a key to replace its assertion in place. Temporary rules accept minutes, hours or days, up to 30 days. Expired entries stop contributing to the prompt at the next read. The next write prunes them. Use `/memory` to inspect the list, `/memory remove 2` to delete one entry, `/memory off` to suspend memory or `/memory clear` to remove all entries and review history.

With memory enabled, a verified mission records up to 128 file-path hashes with the verification time and whether integration needed another attempt. A later clean delivery retires that hint. Records age out after 30 days. The balanced team can request a regression review for these files or a specialist review for changes such as migrations, permissions and cache implementations. Fast and thorough retain their configured reviewer sets. The total budget and concurrency limits still apply.

## Inspect a layout

Share a page with the embedded Mac browser and request a layout audit. The `browser_observe` tool accepts `audit: true`. It measures responsive, tablet and mobile presets, then restores the original preset and refreshes the control IDs. Compare the measured widths, which may be constrained by panel size. The layout samples report horizontal overflow, partially clipped controls and controls whose center point is obstructed. They contain counts only. The ordinary observation still includes visible controls for the restored page.

Use screenshots to investigate warnings. Intentional overlays, scrolling regions and responsive breakpoints may explain them. A clean sample cannot establish full accessibility or visual correctness.
