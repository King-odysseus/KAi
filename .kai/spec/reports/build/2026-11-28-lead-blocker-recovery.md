# Lead blocker recovery and project progress
Date: 2026-11-28

## Done with evidence
1. A blocker no longer prevents discussion. The shared development Lead prompt explicitly separates current evidence from historical reports, names the affected task/gate, compares recovery choices, recommends a small diagnostic/repair or an existing independent step, and asks only for exact decisions/diffs needed. High-risk options can be discussed before implementation approval. Files: lead-recovery.ts, lead-edit-prompt.ts, lead-project-context.ts. Evidence: desktop-lead-recovery.test.ts (8), real agent request budget validation.
2. Blocked saved results expose Plan ways forward with the selected Lead model, including stopped runs with no completed reply. This is an explicit planning request; paid usage is disclosed, unavailable targets remain unavailable, and it does not start Builder or replace its draft. Files: LeadRunLinks.tsx, RightPane.tsx. Evidence: rendered recovery interaction and request-builder tests.
3. Within existing task/repair/spend limits and model availability, a blocked review can ask the same Lead for one recovery-planning reply. Unknown paid spending does not authorise another automatic paid call. A stopped Builder does not automatically resume. File: lead-completion-workflow.ts. Evidence: missing-check recovery, task-limit, unknown-price and existing stopped/session-change tests in desktop-lead-completion.test.ts (25 total).
4. Recovery replies have saved identity. They cannot automatically start Builder even in Auto; the task card offers explicit approval (or draft-only handoff in Discuss). Approving a recovery task can start a useful next action while the original blocked result remains open. No history replay on reload. Files: domain.ts, App.tsx, lead-handoff.ts, RightPane.tsx. Evidence: desktop-lead-handoff.test.ts (20), rendered recovery interaction.
5. No false acceptance: missing checks remain Not checked, failed gates stay open, finished work is preserved, baseline changes and installations are not approved by implication, and unknown dependencies are not declared independent. An unreachable endpoint is not proof that software is missing. Existing idea/edit approvals, Builder permissions and reviewer selection remain separate.
6. Updated the two desktop plan files. Logic is extracted into lead-recovery.ts and reuses the existing Lead conversation/model runner, task card, completion evidence, project context and handoff code. No second planner or tutor.

## Checks
- Final targeted regression: 25 suites passed; 388 tests passed, one skipped (389 total). Includes Lead, provider, learning, handoff, recovery, edits, contracts/IPC, code following, theme and stylesheet suites.
- The skip is an existing optional Ruff installation test. No tools, models or dependencies were installed.
- npm run desktop:typecheck — exit 0.
- npm run build --workspace @kai/desktop — exit 0.
- git diff --check — exit 0; line-ending notices only.
- node apps/desktop/scripts/smoke-lead-completion.mjs --blocked-recovery — final exit 0; six deterministic local HTTP requests, one recovery-planning reply, three Builder request rounds for the initial task. The task intentionally lacks its required verify command, stays Not checked, and produces a concrete diagnostic proposal. No further Builder run starts before approval. A normal follow-up works, the unsent Builder draft is unchanged, and restart retains the proposal and open state without replay.
- Fresh retained final recovery profile: C:\Users\MEGA-M~1\AppData\Local\Temp\kai-lead-completion-HPTDfB.
- Default Electron regression also passed: 11 requests, four review/next-step Lead requests, one approved small-edit request. It exercised two actual Builder edits/checks, approval, fixed composer, light/dark narrow/wide layouts and restart. Retained profile: C:\Users\MEGA-M~1\AppData\Local\Temp\kai-lead-completion-rl5IkK.
- An initial recovery smoke failed because its deterministic provider matched recovery as a review; the fixture matcher was corrected and the scenario rerun successfully. This was not a real model response.
- Original installed-app data and the developer's other project were not changed. Test profiles are isolated and retained; no temporary folders or shared dependencies were deleted or linked.

## Screenshots
Relative to this report:
- workspace-completion-screens/recovery-proposal.png — real Electron recovery task, awaiting explicit approval.
- workspace-completion-screens/recovery-restored.png — task remains Not checked after restart.
- workspace-completion-screens/light-300.png and navy-760.png — standard regression layout.

## Partly / not verified
- Real local/cloud inference quality and native CLI recovery replies were not tested. The real-app test uses a deterministic loopback provider; it proves plumbing, facts, permissions and persistence.
- The app does not prove an arbitrary model-proposed task independent of a blocker. Lead must explain dependencies and existing scope; uncertain recovery proposals need approval. No silent automatic execution of unverified independent work is claimed.
- Executing the newly approved recovery task was tested through rendered handoff interactions; the recovery Electron scenario leaves it pending for approval. The default Electron scenario proves the shared Builder runner and checks.
- Existing task/phase gates are not cleared by this feature. External verification errors, actual model unavailability and unknown prices still need their own resolution.
- The compact header controls and this blocker-recovery extension remain source-only. No installer build, installation, version bump, commit or push in this task.

Report saved directly in this checkout; the connected report tool cannot select the repository and the installed app may have another project open.

