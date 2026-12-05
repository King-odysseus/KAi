# Lead follow-ups receive actual linked Builder evidence
Date: 2026-11-28

## Failure and reproduction
The screenshot shows Lead saying the Builder's actual output is unavailable and searching old reports after the person sends continue.
Two source gaps reproduced this: normal Lead requests used short progress notes instead of actual Builder replies/output, and leadResultReview selected recognised verification checks only. A linked git diff command therefore disappeared from the review payload.
Before the fix, the new regression failed: expected the payload to contain git diff --name-status, but it contained only the task and Builder prose.

## Done
- Every Lead request reloads up to three most recently updated linked Builder conversations for the same project and Lead chat. Summary-only records after restart are resolved to full records; missing, mismatched or partial records are disclosed rather than used as fresh facts. The loader does not save or alter Builder records.
- Bounded sections carry recorded task state, timestamps, complete command outputs (including Git commands) and the actual assistant reply. They are prioritised separately from the 3,000-character progress-note budget.
- The question remains whole. Builder evidence, project notes, spec sections and the open file share the 20,000-character request budget. Oversized sections are omitted whole and named in the context disclosure; code blocks are not sliced.
- Source labels explicitly distinguish recorded output from a freshly run command or a current working-tree inspection. Lead is told to use available recorded output directly rather than reconstruct it from old reports.
- Command evidence includes unknown exit codes honestly and stays scoped to the linked request's time window. Git diff output does not become a passed test merely because it is now available.
- The linked-result card shows actual recorded commands, timestamps and output, including non-test commands. Long command summaries wrap in narrow panes.
- The existing shared runtime redactor is reused before evidence is passed to Lead. The web TypeScript project includes only that browser-safe helper, with no new dependency or Node runtime import bundle.
- Updated NEXT_ROUND_PLAN.md. No changes to edit permissions, spending limits, phase acceptance or Builder handoff policy.

## Files
New: apps/desktop/src/renderer/src/components/lead-builder-evidence.ts; test/desktop-lead-builder-evidence.test.ts.
Updated: App.tsx, lead-project-context.ts, lead-delivery.ts, LeadRunLinks.tsx, RightPane.tsx, styles.css, tsconfig.web.json; existing delivery/panel tests and smoke script.

## Checks
- Before: npx vitest run test/desktop-lead-delivery.test.ts -t "linked git command" — failed for the missing Git command and output.
- Final regression: 26 suites passed; 396 tests passed, one existing optional Ruff installation test skipped (397 total). Includes provider, Lead, learning, recovery, contracts/IPC, theme and stylesheet checks.
- npm run desktop:typecheck — exit 0.
- npm run build --workspace @kai/desktop — exit 0.
- git diff --check — exit 0 with line-ending notices only.
- node apps/desktop/scripts/smoke-lead-completion.mjs --blocked-recovery — exit 0; eight deterministic local HTTP requests, one recovery proposal, two explicit continue requests, three initial Builder request rounds.
- The real Electron run executed a real Git command in the isolated fixture (git --no-pager diff --no-index --name-only /dev/null src/form.js). The test provider rejected continue requests unless they contained both the actual Builder reply and that command's recorded output. Continue passed before and after restart; restart did not replay requests, the Builder draft remained intact and the original verification gate remained open.
- New tests cover full-record loading, project/chat isolation, unavailable/partial runs, pending replies, command time boundaries, CLI-shaped output, unknown exits, combined budgets, whole-section omissions and redaction without modifying saved history.
- Fresh retained smoke profile: C:\Users\MEGA-M~1\AppData\Local\Temp\kai-lead-completion-o2h1Vf.

## Screenshot
workspace-completion-screens/recovery-restored.png (relative to this report) shows the actual recorded Git command available in the result card in the running test app.

## Partly / not verified
- Model quality with real local/cloud inference and live native CLI agents was not tested. The app smoke uses a deterministic loopback provider; assertions inspect the actual outgoing request.
- Evidence is deliberately bounded to recent linked runs and whole sections that fit. Older or oversized output is disclosed as unavailable/omitted, not fabricated. This does not grant a model unlimited access to saved conversations.
- Recorded output can become stale as files change. No current-check success or phase sign-off is inferred from attaching it.
- No original app data, brain data or other project was changed. Test profiles were retained, no shared dependencies were linked and no temporary folders were deleted.
- No installer build, installation, commit, push, version bump or dependency installation. The installed app still needs this source fix installed before testing it there.

Report saved directly in this repository because the connected report tool cannot explicitly target the checkout while the installed app may have another project open.

