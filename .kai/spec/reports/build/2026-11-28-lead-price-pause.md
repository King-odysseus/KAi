# Lead unknown-price review pause
Date: 2026-11-28

## Reproduced
The reported message was exactly: "Paid usage could not be measured. Choose manual review before another paid request."
A new workflow regression failed with that exception in lead-completion-workflow.ts:112 before the fix. The run had a completed Builder reply and token usage for the unpriced gateway/coding alias; automatic paid Lead review threw instead of recording a recoverable task pause.

## Cause
Automatic completion includes Builder spending in its bounded cycle. Unknown model prices leave amountUsd unavailable even when token counts exist. The pre-review safeguard threw an exception, and use-lead-completion.ts / App.tsx displayed it in leadErrors as a red chat failure. Expected continuation stops were also sent through that error callback. Normal messages did not clear the stale error.
This is not evidence that the provider rejected a request or that the user's saved Usage limit was reached. No cloud request error or exhausted usage limit is claimed here.

## Change
- Keep unknown paid spend unknown; no invented prices, no assumption of zero, no changes to saved spending settings.
- Record expected automatic pauses in the saved Builder completion note, without throwing a chat error or sending a pause through the global error callback.
- Show the affected model/alias, explain the unavailable dollar price, and state that normal Lead chat remains available.
- Saved older price-pause notes are recognised too. Their result card shows "Automatic review paused — price unavailable".
- Label the recovery action "Review once with Lead · Paid API" (or the visible model's actual tier) and explain the possible charge. This is one explicitly requested review; unknown cycle spending still blocks automatic continuation and Builder dispatch.
- Clear stale Lead error text when the person starts a new normal message.
- Genuine model, file, session and unavailable-reviewer failures still use the existing error paths.

Files: lead-completion-workflow.ts, LeadRunLinks.tsx, App.tsx, new lead-review-pause.ts. Tests in desktop-lead-completion.test.ts, desktop-lead-panel.test.ts, desktop-lead-model-selector-rendered.test.ts and its existing harness.

## Checks
- Before: npx vitest run test/desktop-lead-completion.test.ts -t "pauses an unpriced" — failed with the exact reported exception.
- After: seven targeted suites passed, 101 tests passed: completion, panel, rendered interactions, handoff, approved edits, themes and stylesheet guards.
- Rendered interaction verifies normal hello sends during a price pause, one review callback uses the selected paid target, no Builder run starts, the Builder draft is preserved, and restart does not replay a request. Both 300px and 760px are exercised.
- Styled narrow/wide review-button bounds and screenshots were checked with the real renderer styles. Focused rendered rerun passed after adding screenshots.
- npm run desktop:typecheck — exit 0.
- git diff --check — exit 0, line-ending notices only.

## Screenshots
Rendered fixture, not the installed app:
- lead-price-pause-screens/pause-300.png
- lead-price-pause-screens/pause-760.png
Both paths are relative to this report directory.

## Limits and remaining work
- This fixes the false chat-error path and makes the stop recoverable. It does not manufacture a gateway price or claim that automatic paid continuation can safely resume with unknown spending.
- No real paid provider or local inference request was made. The exact stopped saved run shown in the screenshot was not modified or resumed.
- The current installed app was not changed. This source fix and the previous Lead-access extension need a new build/install before the person can test them there.
- No commit, push, installation, temporary-folder cleanup, app-data edit or saved-budget change.

Report written directly in this checkout because the connected report tool has no repository-target argument; another project may be open in the installed app.

