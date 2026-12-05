# Workspace completion, code following and independent review
Date: 2026-11-28
Scope: approved Workspace development follow-through in Stage 1. Crew Stage 2 was not advanced.

## Done with evidence
1. Conversation / Code views reuse the existing editor; Follow Builder opens actual changed files, highlights actual changes and pauses for manual inspection or dirty editor buffers. The composer stays fixed. Files: WorkspaceCodePanel.tsx, WorkspaceFilePreview.tsx, workspace-code-follow.ts, Workspace.tsx, App.tsx. Evidence: desktop-workspace-code-follow.test.ts (5); isolated Electron smoke edited real project files and verified an unsaved editor buffer survives switching views.
2. Linked Builder completion returns recorded check outputs, frozen file hashes and acceptance criteria to Lead. States: Review needed, Passed, Needs repair, Not checked, Needs you. Model prose cannot close missing, failed, mocked or stale checks, nor sign off a phase. Files: lead-completion.ts, lead-completion-workflow.ts, use-lead-completion.ts, turn-file-evidence.ts, contracts/lead.ts. Evidence: desktop-lead-completion.test.ts (21), desktop-turn-file-evidence.test.ts (2).
3. Existing spec files and saved task outcomes provide project understanding. Studio board is authoritative when present; otherwise plan.md is delivered. Context notes are budgeted with the request and omitted sections disclosed; user questions remain whole. No second planner or automatic overwrite of project plan/status files. Evidence: desktop-lead-project-context.test.ts (6), desktop-lead-request.test.ts (8); real smoke provider asserts the fallback plan reaches Lead.
4. Separate optional reviewer reuses the existing API/CLI role controls, saved independently from Lead. Automatic review is off until explicitly enabled; changing reviewer removes that opt-in. Replies identify which model reviewed. Files: LeadModelControls.tsx, LeadReviewSettings.tsx, LeadRunLinks.tsx. Evidence: rendered selector suite (8) including separate local/paid selection, persistence, opt-in and restart; workflow tests cover reviewer dispatch and unavailable models.
5. Existing Discuss / Ask / Auto modes remain. Only Auto dispatches an agreed next or repair task after evidence review. Code bounds task count, repair attempts, repeated failure and spending, rechecks settings/session/file hashes after waits, preserves drafts, and prevents replay on restart. Unknown paid usage pauses continuation. Files: lead-handoff.ts, use-lead-handoff.ts, lead-completion-workflow.ts, direct-provider-runtime.ts. Evidence: completion, handoff and direct-provider tests plus two-task Electron smoke.
6. Learn & Code retains its teaching panels and Guided Build. Evidence: desktop-code-learning-tabs.test.ts (2), desktop-learning.test.ts (39 passed, one skipped), rendered learning navigation test.
7. Task actions now share one aligned flex row with equal heights; narrow panes wrap intentionally. Reproduced inherited Send-button margin causing a 5px vertical offset in the rendered test before fixing it. Added alignment/height/bounds assertions at 300px and 760px in light/dark. Generated message disclosure labels wrap instead of causing horizontal overflow. Final Electron smoke asserts zero transcript horizontal overflow and fixed input under scroll at both widths/themes.
8. Updated LEAD_AND_BRAIN_PLAN.md and NEXT_ROUND_PLAN.md with the approved scope and verification limits.

## Checks
- Targeted Vitest command: select test files matching desktop-(lead-|workspace-code|turn-file-evidence|direct-provider|lmstudio|learning\\.|code-learning-tabs|guided-build-engine|stylesheet-guard|themes-generated), then npx vitest run.
- Result: 21 suites passed; 320 tests passed, 1 skipped (321 total). The skip is an optional Ruff installation test; no tool/model was installed.
- npm run desktop:typecheck: exit 0.
- npm run build --workspace @kai/desktop: exit 0.
- git diff --check: exit 0; Git printed line-ending notices only.
- node apps/desktop/scripts/smoke-lead-completion.mjs: exit 0, passed=true, 10 requests / 4 Lead requests. Builder ran real file-write tools and npm test (node --test) for two planned tasks. Lead was not offered mutation tools. Restart retained two Passed task records and made no new requests.
- Fresh isolated smoke profile retained outside repository: C:\Users\MEGA-M~1\AppData\Local\Temp\kai-lead-completion-P359pV. Existing app data and credentials were not copied or modified. No temporary folder cleanup performed.

## Screenshots
- workspace-completion-screens/light-300.png
- workspace-completion-screens/light-760.png
- workspace-completion-screens/navy-300.png
- workspace-completion-screens/navy-760.png
- workspace-completion-screens/review-settings-light-300.png
- workspace-completion-screens/review-settings-navy-760.png
- lead-handoff-screens/dark-760.png (aligned task actions, rendered fixture)
- lead-handoff-screens/light-300.png (wrapped actions, rendered fixture)

## Partly verified / not verified
- Real local inference and real paid cloud reviewer quality were not tested. The Electron smoke uses a deterministic loopback HTTP provider; this is plumbing/evidence/restart proof, not model capability proof. Configured target selection and separate reviewer requests are covered by rendered/injected tests.
- Native CLI agents were not launched for live editor-follow or reviewer checks; normalized CLI patch/write event handling has unit coverage.
- No complete real-project phase sign-off or broad regression sweep of every screen was performed. The full repository suite was not rerun; targeted suites above cover this scope.
- Before snapshots may be unavailable in non-Git projects; KAI labels that limitation and uses current code plus frozen hashes and recorded checks. Old saved runs without frozen evidence stay Not checked.
- No RAG index, training pipeline, extra agent/planner or dependency was added for this change.
- No commit, push, version bump, installer build or installation. The currently installed app remains unchanged; production source output was rebuilt for isolated testing.
- Decisions required: none to finish the authorized source implementation. Real-provider testing and installation remain follow-up verification, not claimed complete.

Report connector returned Transport closed; this artifact was saved directly in the report directory.

