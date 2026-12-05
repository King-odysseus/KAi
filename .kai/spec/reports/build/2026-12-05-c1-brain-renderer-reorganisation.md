# C1 Brain renderer reorganisation

## Requirements checklist

1. **Memory layout and collapsed cards:** Done. The header uses type, summary and RecallFeedback columns; tags align under the title; note previews clamp to two lines; fields sort Note, Why and How first; repeated Project fields are filtered; field text is capped at 80ch. Evidence: `apps/desktop/src/renderer/src/components/BrainView.tsx:563-605`, `apps/desktop/src/renderer/src/styles.css:2457-2589`.
2. **Search cap and paging:** Done. Search requests up to 100, pages results by the shared pager, resets to page one on a new search, and reports when all 100 results were returned. Evidence: `BrainView.tsx:96-147`, `BrainView.tsx:379-410`.
3. **Memory tab ordering:** Done. Search and results come first; Add entry and Show knowledge map are toggles. Evidence: `apps/desktop/src/renderer/src/components/Cognitive1Panel.tsx:758-770`.
4. **Growing lists:** Done. Drafts, urgent notes, Overwatch insights, duplicates, bug references, audit findings, skills, claims, handoffs, tasks, reviews, regressions and tracked repositories use `ListPager`/`usePaged`. Evidence: `Cognitive1Panel.tsx:902-907`, `:921-1001`, `:1089-1116`, `:1272-1282`.
5. **Tab reorganisation:** Done. `kai.tab.c1` remains the persisted key; renamed/removed values safely fall back to Home. Maintenance groups sync, quality, handbook, agent work, checkpoints and exports, skills and raw tools in disclosures. Evidence: `Cognitive1Panel.tsx:74-92`, `:104-115`, `:275-280`, `:805-832`.
6. **Home:** Done. Home shows health and attention counts, removes the repeated Overwatch status card, uses plain counts, and makes Run intelligence cycle primary with other Home actions collapsed. Quality, duplicate, bug-reference and distillation tools are under Maintenance. Evidence: `Cognitive1Panel.tsx:663-752`.
7. **Learning:** Done. Run Records retains experience count, report and both exports; copy states records do not retrain a model and explains verified export requirements. Review project memory is on Learning. Evidence: `BrainView.tsx:476-545`, `Cognitive1Panel.tsx:279`.
8. **Advanced controls:** Done. Manual auto-learn and prune JSON are behind Advanced checks; raw operation and MCP runners are behind a Maintenance disclosure. Evidence: `Cognitive1Panel.tsx:777-832`.
9. **Old labels in tests/scripts:** Searched `test/` and `apps/desktop/scripts/`; no C1 tab label references needed updating. The remaining `Overview` smoke selector belongs to Proxy.

## Verification

- `npm run desktop:typecheck` - passed.
- `git diff --check -- apps/desktop/src/renderer/src/components/BrainView.tsx apps/desktop/src/renderer/src/components/Cognitive1Panel.tsx apps/desktop/src/renderer/src/styles.css` - passed.
- `npx vitest run test/desktop-brain.test.ts test/desktop-cognitive1-drafts.test.ts` - could not start. Vitest config bundling failed with `spawn EPERM` from esbuild in this environment.

## Scope and gaps

Renderer files changed: `BrainView.tsx`, `Cognitive1Panel.tsx` and `styles.css`. No C1 test or script tab label needed an update. Did not touch `apps/desktop/src/main/**` or `packages/contracts/src/brain-mirror.ts`; those paths contain concurrent worktree changes from the other engineer.

## Corrections after review (these replace the points above where they differ)

- The Maintenance tab's load list included operations that change the brain (full cycle, resolve queue, distil, push, prune), so opening the tab would have run them. Only reads are listed now, in `components/c1-tab-loads.ts`, with a test.
- The brain overview metrics had been dropped; they are back under Maintenance.
- Also fixed: a handbook search could leave the list stuck loading, sync errors were hidden, the search form overflowed a narrow window, and card previews showed the `#tags:` line.
- `scripts/smoke.mjs` did need updating. With `KAI_REAL_ENGINE_SMOKE=1` the C1 Brain section passes; the run then stops in the Universal Proxy section, which this change does not touch.
- Final checks: typecheck, the full test suite, build and the default smoke test passed.
