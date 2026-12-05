# Coding request progress and effort controls

## Outcome

Implemented and installed coding-request progress telemetry, per-API-model None/Low reasoning for successful routine tool follow-ups, and safer trimming of older tool results.

## Evidence

- `apps/desktop/src/main/direct-provider-runtime.ts` records local timestamps and emits connecting, waiting, reasoning, writing, tool, and completed lifecycle stages for OpenAI Responses and Chat Completions streams. `apps/desktop/src/renderer/src/components/CrewView.tsx` displays these observed stages.
- `apps/desktop/src/main/model-transport.ts` reads optional gateway stage/detail values while retaining fallback behavior if polling fails.
- `apps/desktop/src/renderer/src/App.tsx` and `Workspace.tsx` expose None/Low for API models. `CrewView.tsx` exposes per-role API effort, including local API providers. `direct-provider-runtime.ts` omits the override on the initial request and after failed tool steps.
- `apps/desktop/src/main/context-trimming.ts` retains useful opening/ending excerpts, paths, error/test lines; recent results and tool IDs stay intact. `packages/contracts/src/request-timeline.ts` defines persisted timestamps.
- Focused tests: 89 passed across `desktop-direct-provider`, `desktop-model-transport`, and `desktop-context-trimming`. `npm run desktop:typecheck` passed.
- `npm run desktop:package` passed after commit. Installer verified 9,174 installed files, copied 4 changed files, and launched KAI (7 processes) from the local install directory.
- Commit `cb43037` was pushed to `origin/main`.

## Timing observations and limitations

Before instrumentation, a KAI local mocked-provider run reported first response 2 ms and first visible text 2 ms. After instrumentation, the same mock reported 2 ms and 2 ms. Its local timeline: request sent 07:59:13.481Z, HTTP response 07:59:13.483Z, first stream/reasoning/visible answer 07:59:13.483Z, complete 07:59:13.484Z. This simulated sample verifies measurement only; it does not demonstrate lower real-provider latency. No gateway machine, model files, or gateway logs were accessed.

## Preserved work

The adjacent Studio interview tests were also run; 18 failed against the already-modified `interview.ts`. That file and unrelated UI edits were preserved and excluded from the feature commit. No live gateway endpoint was available to verify authenticated stage responses. The `kai_project/write_report` tool returned `Transport closed` twice, so this report was saved directly in the project.
