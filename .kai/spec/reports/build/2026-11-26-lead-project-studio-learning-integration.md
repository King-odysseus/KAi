# Lead integration build report — 2026-11-26

## Requirements and evidence

- One project Lead is shared by Workspace and Learn & Code: both mount `LeadConversationPanel` using `leadConversation` selected by active project ID in `App.tsx`; Learn & Code routes questions to `askLeadWithSavedChoice`.
- Project Studio has no Lead tab; its `Start in Workspace` action calls `startStudioInWorkspace`, which opens the chosen project, switches to Workspace, and selects Lead.
- Lead spec context reads `.kai/spec/{brief,decisions,architecture,status,risks}.md` read-only, selects whole relevant sections within budget and reports omissions. Unit tests cover relevance, omission, and fence-safe boundaries.
- Learn & Code supplies the open file as read-only context to the same Lead; its Guided Build learning actions route to Lead while the existing build steps/results and learning record remain mounted. Prior tutor turns are retained in the collapsible archive.
- Shared Lead model choice is stored per project by stable provider/model identity; CodeView and Workspace use the same project key.

## Checks

- `npm run desktop:typecheck`: passed.
- Focused Vitest run: 125 passed, 1 skipped, 1 failed across six suites. The failure is `test/desktop-learning.test.ts > repairs one malformed tutor response without falling back to generic request validation`: actual title `Wrong shape`, expected `Variables hold changing values`.
- Running UI: Learn & Code rendered the shared Lead panel beside the editor; Project Studio showed its existing project tabs and no Lead tab. The displayed Studio discussion was in Interview state; the `Start in Workspace` action was not visible in that state, so that click-through is not verified. The running UI also had no Lead model selected, and no model request was made.
- `git diff --check` reports CRLF-related trailing whitespace on added lines in `LearningPanel.tsx`; no automatic line-ending conversion was applied.

## Gaps

- Could not verify a real Lead response, approval interaction, or project-specific conversation persistence in the UI without selecting a model and sending a request.
- The local dev command built main/preload but could not start another Electron instance: port 5173 was already occupied, and Electron startup failed with `electron.app` undefined in the fallback process. The existing running app remained available for visual inspection.
- No commit or push was made.
