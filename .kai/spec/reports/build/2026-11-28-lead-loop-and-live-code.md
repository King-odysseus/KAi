# Lead inspection loop, Builder return and live code

Status: Done in source and isolated integration checks. Partly verified with real providers. Not installed. Stage 1 only.

## Evidence and cause

- Read the saved Lead run without changing the original profile. Its tool events showed successful reads of a review file, a context-compaction notice, then fresh reads of sections already returned. This was repeated inspection, not a frozen UI.
- `direct-provider-runtime.ts` used Builder-sized tool budgets for Lead. Compaction reduced tool results to 200-character summaries. `RunGuard` detected only identical consecutive calls, so changing ranges and alternating files escaped it.
- Builder completion was handled from the renderer-owned run promise only. A completion reaching another path had no durable reconciliation through the main-process finished event. Busy Lead sessions were rejected instead of queued. A newer unsent handoff also hid the previous real outcome in `BuilderOutcome`.
- Code following ignored actual checkpoint-backed shell diffs because they shared the proposal event type. Highlighting compared already-open buffers, leaving a newly opened edited file without a highlight. Files changed through shell commands could have no write-tool event.

## Changes

- `main/lead-tool-progress.ts` tracks run-local hashes of actual returned lines. Two unchanged rereads trigger a final answer, even if ranges or files differ; new ranges and changed lines remain allowed. Lead inspection has a maximum of 12 rounds and finishes before DeepSeek's segment fold or context folding would discard its evidence. All four direct-provider protocols stop offering tools. Providers ignoring the final-answer request fail explicitly rather than executing more tools. Saved questions/history are unchanged.
- `App.tsx` routes live finished events to fresh saved-record completion handling. `use-lead-completion.ts` queues a result while its Lead is replying, handles it once after Lead becomes idle, and does not replay it on mount/restart. Existing cost, access, task and approval gates remain in force.
- `lead-delivery.ts` identifies the handoff belonging to the actual latest reply. `BuilderOutcome.tsx` keeps that result and its Lead-review action visible even when another task is only in the draft. Linked result actions appear after the Lead transcript; opening Lead review scrolls to them.
- `run-file-follow.ts` subscribes to the existing project watcher, coalesces real disk notifications, validates files through the shared reader, deduplicates hashes and unsubscribes at completion. It does not add another watcher. Automatic observation excludes dependency/output paths and credential file patterns. Observed changes are labelled as potentially including manual edits.
- Actual tool/checkpoint diffs have an optional `applied` flag. Old records with an adjacent real applied-file event still work. Unapplied proposals are ignored. Repeated identical checkpoint diffs no longer steal focus.
- Code view adds Previous/Next touched-file buttons, highlights changed lines when Monaco first opens and follows actual disk updates. Manual navigation pauses follow; unsaved buffers remain protected. No simulated typing is used: a whole saved edit may appear at once.

## Tests and commands

- Initial `npx vitest run test/desktop-lead-tool-progress.test.ts`: four failures reproduced repeated overlapping reads, evidence loss at compaction and excessive inspection rounds. Final file: six passing tests, including changed-line isolation and a model ignoring the final-answer request.
- Initial `npx vitest run test/desktop-workspace-code-follow.test.ts`: two new failures reproduced hidden completed results and absent file navigation. Final file: eight passing tests, including applied diff highlights and unapplied proposal exclusion.
- `desktop-run-file-follow.test.ts`: real filesystem notifications, repeated identical writes, another changed file and unsubscribe after completion pass.
- Rendered interaction test: complete Builder while Lead is busy, reload fresh saved records, review exactly once after Lead is idle, preserve the Builder draft and do not replay on restart.
- Targeted command: `npx vitest run` over desktop Lead, Workspace code, run-file-follow, project-knowledge, turn-file-evidence, direct-provider, local-provider, learning, Guided Build, theme, stylesheet, contract and IPC suites. **29 suites passed; 417 tests passed, 1 skipped (optional existing installation test).** Log: `lead-progress-tests.log`.
- `npm run desktop:typecheck`: exit 0.
- `npm run build --workspace @kai/desktop`: exit 0. Log: `lead-progress-build.log`.
- `git diff --check`: exit 0; line-ending notices only.
- `node apps/desktop/scripts/smoke-lead-completion.mjs`: passed in real Electron with an isolated profile and deterministic loopback provider. Eleven requests, four Lead review/continuation turns, one explicitly approved Lead correction. Two Builder tasks returned for review automatically. The second task edits a file through a real shell command. The check verifies active file following, first-open highlights, Previous/Next navigation, preserved drafts, manual edit protection, light/dark themes, narrow/wide panes and restart without request replay. Log: `lead-progress-smoke.log`.

The first strengthened Electron check exposed the missing direct-tool applied-diff flag and was fixed. A subsequent check timed out before Builder startup; saved evidence confirmed no tool or file edit had occurred. Its startup allowance was increased while keeping actual file-content/highlight assertions.

## Screenshots

- `workspace-completion-screens/code-follow-active.png`: actual edited function highlighted while Builder is running.
- `workspace-completion-screens/code-follow-navigation.png`: Previous/Next navigation after both tasks.
- `workspace-completion-screens/code-follow-navigation-final.png`: rebuilt navigation controls confirmed on one line, with the arrows grouped around the file counter.
- `workspace-completion-screens/light-300.png`, `light-760.png`, `navy-300.png`, `navy-760.png`: narrow/wide and theme checks.

## Limits and decisions

- Real cloud/local inference quality was not exercised; no paid request was made. Native CLI tools were covered by event/contract tests, not a live native-agent run.
- Existing size/ownership limits still apply to displayed files. Disk observation cannot attribute simultaneous manual edits exclusively to Builder and says so.
- Unknown paid pricing still pauses automatic paid continuation. Explicit one-off review or a configured local reviewer remains available; saved usage settings were not changed.
- No original app/brain data or credentials were changed or printed. No dependency install, junction, worktree removal, cleanup of existing temporary/dependency folders, commit or push. Retained smoke-test profiles remain available.
- No installation was requested for this correction yet; the installed app still contains the previous build.
- This report was saved directly in this checkout because the connected project-report tool has no destination argument and the installed app is open on another project.
