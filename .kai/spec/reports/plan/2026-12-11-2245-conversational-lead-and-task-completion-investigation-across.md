# Conversational lead and task completion investigation across KAI modes

Source investigation completed before implementation. No live reproduction of the screenshot or chat-cleaner incident was performed.

## Confirmed findings

- Architect pauses resolve through a dedicated Continue/Finish callback, whereas normal composer messages queue or start runs. Evidence: apps/desktop/src/main/architect-loop.ts (answer/ask), apps/desktop/src/renderer/src/components/Workspace.tsx (queueOrSend), and apps/desktop/src/main/ipc.ts (architect:answer).
- Architect success ends with orchestration status/cost; the original settle function did not synthesize an overall conversational delivery. Evidence: architect-loop.ts (settle and successful approve branch).
- Build with me uses Describe, Brief, Tasks, Build, Report stages and separate approval/continue methods. Its send method routes into brief/task planning and treats post-build messages as the next work. Evidence: build-with-me-service.ts (send/approveBrief/approveTasks/continue), BuildWithMeView.tsx (STEP_NAMES).
- Guided Build Coach explicitly requires the Builder action. Development Lead has additional agreement/handoff restrictions, alongside a more substantial evidence/review/recovery workflow. Evidence: guided-build-engine.ts (coachPrompt/leadCoachPrompt), lead-completion.ts, lead-completion-workflow.ts.
- Crew uses fixed question/request expressions for Ask/Steer/Work routing and already checks remaining goal coverage. Evidence: crew-routing.ts (routeMessage), crew-runner.ts (message/settleWithCoverage).
- Project Studio plan chat takes a message plus current documents and explicit intent, produces proposed actions, then applies them separately. Its prompt has no explicit chat-history argument. Design chat is a different path. Evidence: studio.ts (planChat/planChatPrompt/chatDesign).

## Approved direction

Pilot Architect / Implementer first: contextual interpretation of everyday language; answers resolve outstanding questions; corrections preserve prior decisions and reach existing work; status/explanation questions stay conversational; accurate verified completion and natural persisted final delivery. Preserve participation/access choices. Reuse successful foundations in other modes afterward.

## Limits

The original screenshot's Stopped cause and the chat-cleaner session remain unverified. Worker plan completion alone does not prove the orchestration goal completed. Findings concern source behaviour, not comparative model quality.

This local copy ensures the investigation is available in the actual KAI checkout; the earlier report connector did not create it here.
