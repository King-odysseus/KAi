# Lead handoff modes

Done:
- Discuss only, Ask first (default) and Auto handoff use the shared OptionMenu and persist per Lead conversation. Optional schema fields preserve older chats. No saved access setting is promoted.
- Discuss only keeps the existing manual draft handoff and replacement confirmation. Ask first displays the exact task with an Approve and start Builder action.
- Auto handoff only runs from a new successfully completed Lead request that began in Auto mode. It rereads saved mode after waits. Loading history does not dispatch anything. Stopped/failed runs do not return a dispatchable result.
- Questions, partial replies, incomplete code fences, malformed/multiple tasks and idea proposals cannot auto-start. Separate idea approvals stay manual.
- Shared delivery goes through the existing Builder runConversation path. Builder retains its own model and access settings. Composer drafts are preserved. Project/chat/Builder identity and enabled/busy state are rechecked after waits.
- Source turn IDs are persisted to prevent normal repeat sends after reload. Failed Builder requests remain linked and are not automatically retried. Existing linked-result UI now exposes the sent task and Builder reply inside Lead. No automatic result-to-task chain.
- Lead remains read-only in every mode for API and CLI. Delivery and controls were extracted into helpers and a hook rather than expanding the large components further.

Evidence:
- `npx vitest run test/desktop-lead-handoff.test.ts test/desktop-lead-model-selector-rendered.test.ts test/desktop-lead-routing.test.ts test/desktop-lead-panel.test.ts test/desktop-lead-delivery.test.ts test/desktop-lead-request.test.ts test/desktop-lead-idea-flow.test.ts test/desktop-lmstudio.test.ts test/desktop-direct-provider.test.ts test/desktop-plan-continuation.test.ts test/desktop-guided-build-engine.test.ts test/desktop-stylesheet-guard.test.ts test/desktop-themes-generated.test.ts`: **227 passed across 13 suites**.
- `npm run desktop:typecheck`: passed.
- `git diff --check`: passed; existing line-ending notices only.
- Chromium interaction test verifies mode persistence after reload, exact-task delivery, draft preservation, no history replay, Builder off/busy, and shared mode menu bounds at 300px and 760px in light/dark. Renderer CSS is compiled with installed Tailwind, using the shared Flowbite theme. No dependencies added.
- Screenshots: [dark 300](lead-handoff-screens/dark-300.png), [dark 760](lead-handoff-screens/dark-760.png), [light 300](lead-handoff-screens/light-300.png), [light 760](lead-handoff-screens/light-760.png).

Partly verified: screenshots show the isolated rendered UI harness. Installed Electron and live local/cloud model execution were not verified. Simultaneous approvals across multiple app windows and crash recovery during multi-record dispatch were not exercised.

No commit, push, rebuild, install, model download, saved app-data migration or brain change. No further decision needed for the source implementation. The report connector returned Transport closed, so this report was saved directly.
