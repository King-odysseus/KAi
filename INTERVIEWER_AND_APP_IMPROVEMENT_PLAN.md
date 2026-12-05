# Interviewer and app improvement plan

For Codex. Written 2026-11-13. Part A is the interviewer (Project Studio). Part B is the rest of the desktop app.
Do Part A first, one phase per commit. Part B items are independent; pick in the order given.

## Why this exists

The Kuza interview (Project Studio, `apps/desktop/src/main/interview.ts`) ended after two questions. It did ask for the
stack; the user answered with a long pasted plan that also covered design and scope, so the model judged it had enough.
That was correct, but the app hid it: the finished screen showed only the "Assumed" list, never the questions, the
answers or what was left to the agents. The user concluded the interviewer had assumed everything. The failure is
**visibility and control**, not the model's questions. Fix those first.

Already done (commit c878940): a code guard in `ask()` that asks for the stack, then the design (screen apps), when the
model returns no questions and neither the idea nor any answer mentions them; a `crew` launch destination ("Send to
Crew" fills the Crew goal box with a pointer to `.kai/spec/brief.md`); the `${STUDIO_MAX_ASSUMPTION_CHARS}` template
bug in the interview prompt. Do not redo these.

## Ground rules (this repo's traps)

- Commit trailer must be exactly `Co-Authored-By: <noreply@anthropic.com>`. No model or agent product names anywhere in
  the message (the commit-msg hook rejects them).
- New IPC channel: add it to `ipcChannels` in contracts, the preload, and `ipc.ts`; a new service needs its own late
  `ipcContext.x = x`.
- Any new CSS colour: re-run the theme generator. Use CSS variables, no colour literals. Lucide icons, never emoji.
- Prefer Flowbite wrappers (`UiButton`, `Pill`, `Select`, ...). Do not add another one-off stylesheet block.
- Run targeted tests (`npx vitest run test/desktop-interview.test.ts test/desktop-studio-*.test.ts`), not the full
  suite, and background anything long. `npm run desktop:typecheck` must pass.
- Never `taskkill` electron by name. Package from `apps/desktop`. After packaging, `git status` and restore
  `apps/desktop/package.json` if it was stripped. The user does commit, push, rebuild and install themselves.
- Contract changes keep old saved interviews loading: new fields get `.default(...)` or are optional, because
  `%APPDATA%\KAI\studio\interviews.json` already holds finished ones.
- Do not stage `.kai/spec/code-guide.json`, `.kai/plans/`, `.kai/spec/.history/` or `scratch/`; they are not part of
  this work.

---

# Part A. The interviewer

## A1. Show the whole interview on the finished screen (small, do first)

Problem: the finished view in `StudioView.tsx` renders only `state.assumptions`.

Do:
- On `state.status === 'done'`, render a recap in the same card: each question with the user's answer (collapsed to a
  few lines with an expand control, never hidden behind an ellipsis, see the artifact-card design memory), a
  "Left to the agents" list for skipped questions, and the Assumed list.
- Label each item by source: Decided (you answered), Left to the agents (you skipped), Assumed (the model chose).
- Add a "Questions asked: N of 10" line.
- Pure renderer change plus a selector in `packages/contracts/src/interview.ts` if one is missing.

Accept: a finished interview shows all rounds; a test renders the recap from a fixture state with 2 answered, 1
skipped and 3 assumptions.

## A2. Assumptions become actionable (medium)

Problem: assumptions are dead bullets. A wrong one ("Payments not handled by Kuza") can only be fixed by editing the
brief by hand.

Do:
- Contract: assumption objects `{ text, risk: 'high'|'medium'|'low', status: 'assumed'|'confirmed'|'changed' }`.
  Keep reading old `string[]` and map it to `risk: 'medium', status: 'assumed'`. Update `interviewReplySchema`,
  `INTERVIEW_JSON_SCHEMA`, `withinShape`, `parseInterviewReply`, `briefMarkdown`.
- Prompt: ask the model to rate each assumption's risk (does a wrong guess change what gets built?). Order high first.
- UI: per assumption, Keep / Change / Ask me. Change opens an inline text box; Ask me turns it into the next question
  and spends one question from the budget.
- New IPC `interview:assumption` (confirm, change, ask). Changing one must not drop rounds (unlike `correct()`); it
  edits the assumption, re-writes the brief if the interview is done, and records it under "What you decided".

Accept: tests for old-shape state loading, risk ordering, confirm, change (brief rewritten), ask-me (question
appended, budget decremented, refused when the budget is spent).

## A3. A topic checklist tracked in code, not only in the prompt (medium)

Problem: required topics are enforced by two regexes in `interview.ts` (`STACK_PATTERN`, `DESIGN_PATTERN`) and only
when the model asks nothing. Regexes miss synonyms and match incidental words.

Do:
- Define the topics in contracts: users and roles, data and where it lives, stack, hosting, integrations, auth and
  accounts, payments, design (screen apps only), acceptance criteria.
- The model returns, per reply, a `topics` map: each topic `decided | assumed | open` with a one-line source ("answer
  2", "idea", "assumed: ..."). Store it on the state (`.default({})`).
- `ask()`: if the model wants to finish and a required topic is `open`, ask about it (replace the regex guard; keep
  it only as the fallback when the reply has no `topics`). `assumed` topics are not forced, but are surfaced in A1/A2.
- Brief gets a "Coverage" table (topic, status, source).
- "Ask about everything still assumed" button queues those as questions up to the remaining budget.

Accept: tests where the model says design is `open` and the interview refuses to finish; where a topic is `assumed`
and it finishes; where the reply has no `topics` and the old guard still works.

## A4. Read the idea before asking (medium)

Problem: Kuza's idea was already a spec, and question 1 ("what should v1 nail?") ignored that.

Do:
- Add a step 0 on `start()`: one model call that returns `{ stated: topics already in the idea, gaps: topics missing }`
  using the A3 topic list. Show the user "I read your idea. It already covers X, Y, Z. I'll ask about A, B."
- Seed the topic map from it, so round 1 asks only about gaps. For a short idea this is a no-op.
- Cap the idea passed to the prompt (long ideas are re-sent every round); keep a compact summary after step 0 and
  send that plus the original only when needed.

Accept: a fixture with a long, detailed idea produces a first question about a real gap, not about scope already
stated; a one-line idea still gets the normal first question.

## A5. Long pasted answers are split, not re-read (small-medium)

Problem: a pasted multi-section answer settled design, scope and stack at once, but each round re-sent the blob.

Do:
- On `answer()`, when an answer is over ~600 characters, one extra model call returns the topics it decides (A3
  vocabulary) and a 3-line summary. Store the summary as `item.summary` (optional field). Prompts use the summary in
  later rounds; the brief keeps the full answer.
- Mark the covered topics `decided` with source "answer N".

Accept: a test with a long answer ticks design and stack and later prompts contain the summary, not the blob.

## A6. Review step before the brief is written (medium)

Do:
- Add status `reviewing` between `asking` and `done`. When the model has nothing left to ask (or the user finishes),
  show one screen: goal, coverage table, assumptions with Keep/Change/Ask me, and a single "Write the brief" button.
- `finish()` and the empty-round path go to `reviewing`; `complete()` is called from the new `confirm` IPC.
- Old `done` states are untouched.

Accept: tests for the new transition, that no brief is written until confirm, and that Back from review reopens
questions without losing answers.

## A7. Defaults from the user's own history, locally (medium)

Constraint (learning-loop policy): local, brief, from a template, no new recording.

Do:
- Read finished briefs already on disk (`%APPDATA%\KAI\studio\interviews.json`) and extract the stack/hosting/design
  answers with the existing parsers. If two or more past projects share a stack, offer it as the recommended option in
  the stack question: "Your last 2 projects used Django + PostgreSQL on Railway".
- No new files, no telemetry, no model call for this; a pure function over stored states.

Accept: a test with three stored states yields the shared stack as recommended; with no history it falls back to the
current options.

## A8. Make the budget visible and steerable (small)

Do:
- Show "Question 2 of 10" in the composer line and an "Ask me about..." menu listing open and assumed topics (A3).
  Replace the hidden Extend with a visible "5 more" button that explains the 20-question ceiling.

Accept: the counter matches `interviewQuestionBudget`; picking a topic queues a question for it.

## A9. Studio to Crew, finish the loop (small)

Do:
- "Send to Crew" currently only fills the goal. Add the brief's coverage table and the open assumptions to the crew
  goal when the goal fits under 4,000 characters; otherwise keep the pointer.
- When the brief is edited after a crew run starts, show "The brief changed since this run began" on the run with a
  one-click "Tell the Lead" that sends the diff as guidance (use the existing `crew:answer` guidance path).

Accept: tests for the goal text under and over the limit; the stale-brief banner appears after a brief edit.

---

# Part B. Other improvements across the app

Source: the project's own memory notes and plan files (UPGRADE_PLAN.md, KAI_DESKTOP_PRODUCT_AUDIT_2026-10-04.md,
the open items from the 2026-11-07 brainstorm). These are recommendations, not verified against current code; confirm
each still applies before starting.

1. **Crew parallelism.** Listed as still open. Needs the Autopilot-style parallel-session pattern, not a quick edit.
   Biggest speed win for the Crew tab.
2. **Spec screen with drift detection.** The brief, artifacts and board are written once and edited by hand. Show where
   code and board have drifted from `.kai/spec` and offer to update either side. This also powers A9's stale-brief
   banner.
3. **Review "Accept" and a board gate.** The Review page can show changes but acceptance does not gate a card. Add
   Accept/Reject, and a board rule that a card cannot move to Done without it (configurable).
4. **One "project" concept.** Studio plans, desktop projects, Crew runs and composer conversations are linked by ad hoc
   ids (`linkedProjectId`, `ensureStudioDesktopProject`). Add one project page showing the plan, board, runs, crew runs
   and conversations together, and make "which folder is this?" answerable in one place.
5. **Styling consolidation.** The Flowbite/VS Code consistency goal is still the standing UI debt: `styles.css` is
   15,000+ lines plus several patch-named sheets. Move screens to Flowbite wrappers one view at a time, starting with
   those touched in Part A, and delete dead rules as each moves. Do not add new one-off blocks.
6. **Run evidence everywhere.** The 2026-10-04 audit's theme was "the app said one thing and did another". Add a
   regression test for each claim the app makes at a handoff (Studio generate, crew check gate, proxy route restore):
   the claim must be verified from state, not from the agent's say-so.
7. **Crew and Studio cost visibility.** There is a Cost tab; surface the running cost and the limits policy (no
   arbitrary caps, a limit asks Continue/Finish) in the composer line and the Crew header, not only in a tab.
8. **Saved-recipe flow exercised end to end.** The brainstorm noted it has not been run. Add a UI-level test and fix
   whatever it finds.
9. **Test suite speed on Windows.** Tests time out under load. Split fast contract/unit tests from the slow
   integration ones, add a `test:fast` script, and have CI and the user's close-out run the fast set first.
10. **Onboarding for newcomers.** The interviewer already writes plain language for newcomers. Add a one-screen first-run
    path: pick a project type, see the interview with its recap (A1), and land on the board, with the tour lessons
    pointing at it.
11. **Brief export and sharing.** Export the finished brief and coverage table as a single shareable file (markdown,
    plus the existing artifact route) so a client or teammate can approve scope before building.
12. **Preview harness.** Previewing the KAi project OOMs. Cap what the preview indexes, or document that previews must
    use a small fixture project, so visual checks stop being skipped.

## Suggested order

A1, A8, A2, A6, A3, A4, A5, A9, A7, then Part B items 2, 3, 6, 1, 4, 5, 7 to 12.

## Done means

Each phase: typecheck passes, targeted tests pass, new behaviour has a test, no unrelated files staged, one commit
with the trailer above, and anything not checked by eye stated plainly in the commit body.
