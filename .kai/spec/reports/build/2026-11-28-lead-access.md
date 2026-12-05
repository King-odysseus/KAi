# Lead access and approved corrections
Date: 2026-11-28

## Done / evidence
1. Separate saved Lead access: Read-only (legacy/default), Ask before edits, Plan edits allowed. Builder handoff, Builder access and model selections remain separate. Evidence: LeadEditControls.tsx, use-lead-edits.ts, optional leadAccess / leadEditProposals contract fields; rendered selector test saves both edited modes, reloads, verifies handoff unchanged and preserves the Builder draft.
2. One small edit proposal per reply, with exact original/replacement diff, reason, Approve exact edit and Decline edit in Lead. The model keeps read-only tool permissions; KAI applies the saved proposal through new validated IPC methods. Evidence: main/lead-edits.ts; desktop-lead-edits.test.ts (24 cases); isolated Electron smoke proposes and approves a real correction.
3. Changed-file safety: expected hash, current-difference display, conflict state, refreshed preview, fresh explicit approval; ambiguous or changed source text is rejected. Session/project/access and proposal are rechecked after waits. Evidence: service tests for changed files, refresh, original-text conflict, changed access and changed project. A refreshed proposal cannot auto-apply.
4. Limited automatic plan maintenance: only existing unchecked steps may become checked, with a matching recorded Passed task and still-current file hashes. Missing, failed, stale and cross-project evidence stay pending. Scope, decisions, baseline changes, code and reopening finished steps need explicit approval. Evidence: plan maintenance tests, exact-file guards in main/lead-edits.ts.
5. One plan: Studio board takes precedence over plan.md. Existing cards cannot be removed through this flow; review/check records and acceptance policy cannot be manufactured. Marking Studio Done reuses doneBlockedBy and real verification history/current hashes. Differently cased plan/board paths use the same guards. Evidence: authoritative Studio tests, main/lead-edits.ts and existing board.ts evidence guard. No phase acceptance is inferred from a model reply.
6. Larger implementation still goes to Builder. An edit block suppresses duplicate Builder dispatch and task controls for that reply. Internal result/reviewer requests remain read-only; new-idea approvals retain their separate flow. Evidence: runnableLeadTask regression, App.tsx integration, service reviewer-role rejection.
7. Model messaging: the development Lead explains that small corrections can use KAI's approval flow, retains practical Markdown formatting, and does not treat an unreachable local endpoint as proof of missing software. Existing Guided Build tutor prompt remains separate. Evidence: lead-edit-prompt.ts and prompt tests.
8. Updated the two desktop plan documents. New logic was extracted into focused main, contract, hook and UI files instead of expanding the large App/IPC files with the implementation.

## Checks
- Targeted Lead, completion, learning, routing, model selection, handoff, code view, provider, theme and stylesheet suites: 22 suites passed; 345 tests passed, one skipped (346 total).
- Additional IPC and contracts: npx vitest run test/desktop-contracts.test.ts test/desktop-ipc-registry.test.ts — 27 passed.
- Combined unique total: 24 suites, 372 passed, one skipped. The skip is an existing optional Ruff installation test; no installation was run.
- After final path-case change: npx vitest run test/desktop-lead-edits.test.ts test/desktop-contracts.test.ts test/desktop-ipc-registry.test.ts — 51 passed.
- npm run desktop:typecheck — exit 0.
- npm run build --workspace @kai/desktop — exit 0.
- git diff --check — exit 0, line-ending notices only.
- node apps/desktop/scripts/smoke-lead-completion.mjs — exit 0; passed=true; 11 total requests, four completion/next-step Lead requests, one edit request. Two Builder tasks still complete and are reviewed, then a small Lead correction is previewed and approved. Actual project file content is checked before and after approval; no extra Builder invocation occurs; unsent Builder draft remains unchanged. Restart retains access and applied proposal without replay.
- Isolated Electron test checks zero transcript horizontal overflow and fixed input under scroll at 300px and 760px in light/navy themes. Saved screenshots below.
- Fresh retained test profile outside the repository: C:\Users\MEGA-M~1\AppData\Local\Temp\kai-lead-completion-7Rwep6. No original app data or credentials copied or printed. No temporary directories deleted.

## Screenshots
- workspace-completion-screens/edit-before-approval.png
- workspace-completion-screens/light-300.png
- workspace-completion-screens/light-760.png
- workspace-completion-screens/navy-300.png
- workspace-completion-screens/navy-760.png
- workspace-completion-screens/review-settings-light-300.png
Paths are relative to this report's directory.

## Partly / not verified
- Actual local/cloud model quality and live native CLI proposal formatting were not exercised. Electron uses a deterministic loopback HTTP provider. Provider-independent broker rules and existing runtime read-only policy are tested; this is not live inference proof.
- A real Studio project was not driven through an automatic Done transition in the running app. The service rejects missing board gates, and completion changes reuse Studio's existing evidence verifier.
- Lead corrections are intentionally limited to existing project text files up to 100KB, one unique replacement per proposal and at most 200 original/replacement lines combined. New files, larger implementation and commands go through Builder.
- Code corrections do not run verification commands or mark themselves checked. They report that they are unverified; phase gates stay open.
- Editor inspection remains independent: a paused/editing Code view may need Reload to show an approved Lead correction; unsaved buffers are not replaced.
- This change does not add full-access mutation tools, a second planner, new dependencies, model training or an installer.
- No commit, push, installation or version bump. The installed app remains the previously installed build; current source output was rebuilt only for isolated testing.

No user decision is needed to finish this source implementation. Installation and real-provider verification remain follow-up work.

Report saved directly in the requested repository. The connected report tool has no repository-target argument and cannot safely be assumed to target this checkout while the installed app may have another project open.

