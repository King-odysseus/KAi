# Lead execution loop

Done: reproduced and fixed the direct-provider execution loop. A Lead handoff triggered 21 HTTP model requests before the fix; the regression now finishes after one. Saved run events also showed repeated blocked commands and plan updates.

Cause: the shared runtime applied Builder pending-plan and unfinished-work execution nudges to read-only Lead conversations, while advertising execution tools.

Changes: a shared Lead read-tool allowlist filters all four provider protocols. Execution rejects hallucinated writes and helper batches. Lead replies bypass Builder execution nudges, including steering and context continuations. The Lead prompt preserves the selected option and keeps failed verification open.

Tests: `npx vitest run test/desktop-lmstudio.test.ts test/desktop-direct-provider.test.ts test/desktop-plan-continuation.test.ts test/desktop-lead-routing.test.ts test/desktop-guided-build-engine.test.ts` — 154 passed across five suites. Tests cover a one-request handoff, hallucinated write and multiple helper calls, and unchanged file contents.

Typecheck: `npm run desktop:typecheck` — passed.

Not verified: live cloud or local inference, CLI loop behaviour, and installed-app UI. No screenshots, rebuild, install, commit or push this pass. No saved app data changed. The write_report connector returned Transport closed, so this report was saved directly.

Editing switch: not implemented. Recommendation: explicit proposed changes with Ask as the default; approved code changes go through Builder. Any automatic scope requires a separate decision.
