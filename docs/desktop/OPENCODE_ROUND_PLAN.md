# OpenCode Round Plan

Status: **planned, nothing built yet** (written 2026-12-23, against `main` at 1.3.78).

This round has two goals. The first is to make KAI judge and drive each model by what it can actually do. The second is to give the desktop UI one consistent set of rules for type, spacing and layout. Several ideas come from comparing KAI with OpenCode v2.6.x (anomalyco/opencode). The rest are the user's own list of engine fixes.

Item ids used throughout:

- **Y** — engine items (the user's list)
- **O** — ideas borrowed from OpenCode
- **U** — UI features
- **R** — UI rules

---

## 0. Ground rules for every item

1. **One reviewed commit per item.** At the end of each phase: full fast suite, both typechecks, push once, package, install, and verify the `app.asar` hash. Launch the build once with a temporary profile before installing.
2. **Check screens before shipping.** Any item with a visible change gets screenshots from the preview harness (`docs/desktop/PREVIEW_HARNESS.md`). Never use the real profile.
3. **Known failing tests are not ours.** `desktop-working-memory` ("keeps every rule…") and the `typecheck:portable` errors in `desktop-brain` / `desktop-direct-provider` tests were already failing before this round. Do not chase them, and do not count them as regressions.
4. **New `AppSettings` fields need four edits** or they silently do not save:
   - the schema in `domain.ts`
   - the `settings:update` zod object in `contracts/ipc.ts`
   - the `SettingsUpdate` interface in `contracts/ipc.ts`
   - `SETTINGS_GROUPS` in `renderer/src/components/settings-groups.ts`
5. **New IPC channels** go in `ipcChannels`. **Any colour change** means re-running `node apps/desktop/scripts/generate-themes.mjs`.
6. **Run-state UI is a line, not a panel.** Use one sentence plus the composer edge colour. Red means needs you, amber means waiting, muted red means failed.
7. **No borders as highlight.** Selection, hover and focus use a surface tint.
8. **Lucide icons only.** No emoji in the UI.
9. **No arbitrary caps.** A limit asks Continue/Finish instead of killing the run.
10. **Two failed attempts on an item → stop and ask.**
11. The repo is **public**. Keep machine names, addresses and keys out of code comments, docs and fixtures.

---

## Phase 0 — Measure first

Nothing in later phases can be judged without a baseline. This phase changes no behaviour.

### Y10 · Nightly test runs with kept scores

- **Today.**
  - `main/benchmark.ts` sets up two benchmark projects (`benchmark-set.ts`, `benchmark-hard-set.ts`) as saved evals.
  - `main/scheduler.ts` (`DesktopScheduler`, `ScheduleStore`) already runs scheduled work.
  - `main/run-scores.ts` (`RunScoreStore`) keeps per-run outcomes.
  - Nothing ties the three together, so the benchmark only runs when someone starts it.
- **Change.**
  1. Add a built-in schedule kind `benchmark`. It runs both benchmark sets against each enabled model. Default time is 03:00 local, and it is **off by default**; Settings turns it on.
  2. Store each night as one record in a new `benchmark-history.ts` store. The record holds: model id, provider, endpoint, KAI version, git sha, per-task pass/fail, rounds, tokens, wall time, edit style used and nudges used. Keep 90 days.
  3. Flag a regression when a model's pass rate drops by ≥ 2 tasks against its 7-night median. Show it as one red line on the Usage page and as a notice on the next launch.
  4. Add `kai bench` to the CLI for a manual run of the same thing.
- **Files.** `scheduler.ts`, `benchmark.ts`, new `benchmark-history.ts`, `ipc.ts` (+ channels), `index.ts` (wiring), CLI entry, Settings (schedule toggle).
- **Tests.**
  - The history store round-trips and prunes.
  - The regression rule fires at −2 and not at −1.
  - The schedule is due at the right time across DST.
- **Done when.** One manual `kai bench` run on the gateway produces a stored record, and a second run shows a comparison.
- **Risk.**
  - The gateway serves one request at a time, so a nightly run must yield to a real run. The bench checks the job lane and waits.
  - Cost on paid providers: the bench runs only on models the user ticks.

### U10 · Nightly scores view

- On the **Usage** page, add one card with one row per model. Each row shows the latest pass rate, a 14-night sparkline, and a red dot when a regression was flagged.
- Clicking a row opens that night's per-task results.
- Use the existing `Card`, `Table` and `PageHeader` primitives.

### Screenshot baseline

- Run the preview harness over every page in **two themes**, dark base and light, and save the results under `.tmp/baseline-2026-12/`.
- Phase 1 is compared against these.

---

## Phase 1 — UI foundation (rules R1–R7)

Measured on 2026-12-23 across the 12 renderer stylesheets (~25k lines):

- 45 distinct font sizes. The most common are 11px (247 uses), 12px (210), 10px (169) and 9px (57).
- 230 distinct paddings, 40 gaps and 32 radii.
- 8 font weights and 10 line heights.
- `design-system.css` has no type or spacing tokens.

### R1 · Type scale

Add these tokens to `design-system.css`:

| Token | Size / line height | Use |
|---|---|---|
| `--text-xs` | 11px / 16px | labels, badges, timestamps, status bar (the floor) |
| `--text-sm` | 12px / 18px | secondary text, table cells, tab labels, hints |
| `--text-base` | 13px / 20px | UI text, buttons, inputs, menus |
| `--text-chat` | 14px / 22px | chat messages, composer |
| `--text-lg` | 16px / 24px | page and section titles |
| `--text-xl` | 20px / 28px | empty-state headings only |
| `--text-code` | 12.5px / 18px | monospace |

- **Weights.** `--weight-body: 400`, `--weight-label: 500`, `--weight-title: 600`. No other weights.
- **Small labels.** Use `--text-xs` plus the muted colour. Never go below 11px.

### R2 · Spacing and control size

- Spacing tokens: `--space-0_5: 2px`, `--space-1: 4px`, `--space-2: 8px`, `--space-3: 12px`, `--space-4: 16px`, `--space-6: 24px`, `--space-8: 32px`, `--space-12: 48px`.
- Where to use them:
  - inside controls: 4–8px
  - between items in a group: 8px
  - card padding: 16px
  - between sections: 24px
  - page margin: 24–32px
- Control heights: `--control-h-compact: 28px` and `--control-h: 32px`. These apply to buttons, inputs, selects and tab heights.
- Radii: keep the existing `--radius-control`, `--radius-card`, `--radius-pill` and `--radius-composer`, and remap all other radii to these four.

### R3 · Composer (`components/ui/Composer.tsx`, `ComposerRunLine.tsx`)

- `--chat-column: 46rem`. The composer and the message column share this width and are centred. `--composer-max` drops from 72rem to the chat column.
- Input text uses `--text-chat`. The input grows from 1 to 12 lines (unchanged).
- One toolbar row under the input, in `--text-sm`, in a fixed order: **attach · model · mode · enhance · ⋯ · send**. Anything else goes in the ⋯ menu.
- The run line stays a single line plus the edge colour, as today.
- The placeholder says what Enter does and mentions `/` for commands.

### R4 · Messages

- **User turns.** Right-aligned bubble with a surface-tint background, `--radius-card`, max 80% of the column.
- **Agent turns.** No bubble, full column width.
- **Tool activity.** Each group collapses to one `--text-sm` muted line, such as "Read 3 files · Edited App.tsx". Click to expand. This follows the 1.3.70 thread style.
- **Spacing.** `--space-4` between turns, `--space-2` within a turn.
- **Headings inside replies.** 14–15px at `--weight-title`, never page-title size.

### R5 · Tabs (`components/ui/TabBar.tsx`)

- Strip height is `--control-h`, labels are `--text-sm`, and the gap is `--space-1`.
- The selected tab gets the surface tint and keeps the same font weight, so labels do not shift.
- Show about 6 tabs. The rest go under a **More** menu instead of wrapping, and scrolling stays as the fallback.
- Icon-plus-label pairs use a 14px Lucide icon with a 6px gap. The same rule applies everywhere in the app.

### R6 · Motion and pacing

- Two durations, `--motion-fast: 120ms` (hover, press) and `--motion-base: 200ms` (menus, panels), both ease-out. Both drop to `0ms` under `prefers-reduced-motion`.
- **Streaming text.** Flush on a ~50ms frame, not on every chunk.
- **Auto-scroll.** Follow only while the reader is at the bottom. This is how `ActivityCard` already behaves.
- **No layout shift on lines being read.** Reserve space for status lines and chips before they appear.
- **Spinners.** Show one only after 400ms.

### R7 · Colour use

- Text has three levels: `--text-primary`, `--text-muted`, `--text-faint`.
- The accent appears only on the primary action and the selected state, never on decoration.
- Status colours keep their meaning: red means needs you, amber means waiting, muted red means failed, and green means done.

### Rollout steps

1. **Tokens.** Add all of R1, R2, R6 and R7 to `design-system.css` and regenerate the themes. No visual change yet.
2. **Scripted remap.** One pass over all stylesheets, committed one stylesheet at a time, using this mapping:
   - `8–10.5px → --text-xs`
   - `11–12.5px → --text-sm`
   - `13px → --text-base`
   - `14–15px → --text-chat`
   - `16–19px → --text-lg`
   - `20px+ → --text-xl`
   - `em` sizes are reviewed by hand
   - padding and gap snap to the nearest `--space-*`
   - weights 620–800 → 600, and 500 stays

   Check `git diff --stat` for CRLF damage after each file.
3. **Composer, messages, tabs** (R3–R5).
4. **Calmer headers (U15).** Conversation, Lead and Crew headers each become one row. Secondary controls go into the `ActionsMenu`, and no label appears twice.
5. **Graph header (U13).** Replace `.graph-head` with the shared `PageHeader`.
6. **Screenshots.**
   - Show the user Workspace and one dense page (Usage) before going further.
   - Then shoot every page in all 9 themes and compare against the Phase 0 baseline.
   - Fix wrapping on dense pages (Usage, Operations, Git) with layout changes, not smaller text.

- **Done when.**
  - `grep` finds no `font-size` below 11px and no font size outside the tokens (except `em` exceptions noted in the commit).
  - All pages pass the 9-theme screenshot check.
- **Risk.**
  - Larger text means less fits on dense pages.
  - Unlayered legacy CSS in `styles.css` beats Tailwind layers, so check computed styles, not just the source.

---

## Phase 2 — Model smarts

### Y2 · Number of pushes depends on the model (merge the loops first)

- **Today.**
  - `MAX_UNFINISHED_NUDGES = 20` (`direct-provider-runtime.ts` ~570) is used in **four** near-identical blocks: Responses, Chat, Anthropic and Gemini (~1803, ~2366, ~2845, ~3092).
  - `ModelProfile.maxNudges` (strong 0, capable 2, weak 4, in `model-tier.ts`) exists but is unused.
- **Change.**
  1. Extract the four blocks into one pure helper, `unfinishedNudgeDecision(profile, nudges, text, plan) → 'nudge' | 'ask' | 'stop'`. Behaviour must not change in this commit.
  2. Second commit: replace the constant with `profile.maxNudges`, with a floor of 1 for weak and capable models. When the budget is used up, show the existing Continue/Finish question (run limits policy: ask, don't kill).
  3. Once Y1 lands, the budget comes from the measured level instead of the name.
- **Tests.**
  - The helper has a table test across tiers and counts.
  - The four call sites have a snapshot test showing they pass identical inputs.
- **Done when.** A strong model ends on its own turn end with zero nudges, and a weak model is nudged at most 4 times before the question appears.

### Y1 + U9 · Judge each model by testing it, not by its name

- **Today.**
  - `classifyModelTier()` matches substrings of the model id, and unknown ids fall to `weak`. That is why `gateway/coding` is treated as weak.
  - `model-probe.ts` only checks that tool calling works.
  - `run-scores.ts` already computes per-model failure rates (`MIN_RUNS_TO_JUDGE = 5`).
- **Change.**
  1. **Capability probe** (`model-probe.ts`, new `probeCapability()`). About 6 short scripted checks, cached per `provider + endpoint + model`:
     - calls a tool with correct JSON args
     - follows a two-step instruction
     - find/replace edit accuracy on a 30-line file
     - V4A patch accuracy on the same file
     - stops when told the work is done
     - does not narrate instead of acting

     Each check scores 0/1, the total gives a starting tier, and per-style edit scores feed Y7. The probe runs on first use of a model and again when KAI's version changes the probe. It never runs during a real run, and on the gateway it waits for the lane.
  2. **Evidence override.** After `MIN_RUNS_TO_JUDGE` real runs, `run-scores` can move the tier one step up or down: failure rate under 15% → up, over 50% → down. Nightly bench results (Y10) count as runs.
  3. **Manual override (U9).** New `AppSettings.modelTierOverrides: Record<modelKey, 'strong'|'capable'|'weak'|'auto'>`, which needs the four edits from rule 4. In the Settings → Models card, each row shows the measured tier, the last probe score, the source (probe / runs / name / manual), and a **Treat as…** select.
  4. **Resolution order.** `profileForModel()` becomes `resolveModelProfile(key)`: manual override → evidence → probe → name guess. Everything that reads the profile is unchanged.
- **Files.** `model-tier.ts`, `model-probe.ts`, `run-scores.ts`, `direct-provider-runtime.ts` (~1498), `domain.ts`, `contracts/ipc.ts`, `settings-groups.ts`, `SettingsView.tsx`.
- **Tests.**
  - Each step of the resolution order.
  - The probe scorer on canned responses.
  - The evidence step-up and step-down thresholds.
  - A settings round-trip for the new field.
- **Done when.** `gateway/coding` shows a measured tier with source "probe" in Settings, and a run on it uses that profile.

### Y3 · Tell the model how careful to be

- **Today.**
  - `gateway-request.ts:54` deletes `reasoning_effort` on purpose, because the gateway would let it override its own setting. The gateway gets `gateway_effort` from `AppSettings.gatewayEffort` instead, and `'default'` means it is not sent.
  - Other providers get `reasoning_effort` only on the routine path (~3392).
- **Change.**
  - Add a per-tier default effort:
    - strong: `medium`
    - capable: `medium`
    - weak: `low` for chat-only models, or `high` for reasoning models that loop at low effort. Which one applies comes from the probe.
  - **Gateway.** When `gatewayEffort === 'default'`, send the tier default as `gateway_effort`. A user choice always wins.
  - **Other OpenAI-compatible, DeepSeek and Anthropic.** Send `reasoning_effort` / `thinking` on every path, not just routine, when the provider supports it. Leave it out for providers known to reject it, and retry once without it on a 400 that names the field.
- **Tests.** Request-body tests per provider, the user override winning, and the retry on rejection.
- **Done when.** Request logs show an effort value on every own-model request.

### Y4 · Make models act instead of talking

- **Today.** No path ever sets `tool_choice` to required. The wrap-up turn sets "no tools".
- **Change.**
  - When all of these hold:
    - the plan has open items
    - the last reply had no tool call
    - the reply text announces work (`announcesUnfinishedWork`)
    - the tier is weak or capable

    then the next request sets `tool_choice: 'required'` (Chat/Responses) or `{type:'any'}` (Anthropic).
  - **Fallback.** On a 400/422 naming `tool_choice`, remember per model that it is unsupported and fall back to a text nudge.
  - **Exits.** Never force a tool on a wrap-up turn, on a Lead answer turn, or when the model asked the user a question (`awaitsTheUser`).
- **Tests.**
  - Forced on the right turn only.
  - Never on wrap-up or question turns.
  - The fallback memory.
- **Done when.** On the bench, the "talks instead of acting" failures drop to zero for weak models.

### Y7 · Use the editing style each model is best at

- **Today.** `apply_patch` (V4A) and `edit_file` / `multi_edit` (find/replace) are both offered to every model.
- **Change.**
  - The probe (Y1) and the nightly bench (Y10) record success per style per model. The model's **preferred style** is the one with the higher success rate after ≥ 5 samples. Until then the default is find/replace for weak models and patch for strong ones.
  - The preferred style's tool is listed first, and the system prompt says to use it. The other tool stays available. Don't remove tools, because changing the tool list breaks the gateway prompt cache.
- **Tests.** Style choice from the recorded scores, and a stable tool list across turns.

---

## Phase 3 — Context and cache

### Y5 · Stop models re-reading files

- **Today.** Only the Lead has the guard (`lead-tool-progress.ts:38`). `turn-digest.ts` helps between turns, but builder, Auto, Build with me and Crew runs can re-read the same file many times within a run, especially after a fold.
- **Change.**
  - Add a per-run `ReadLedger` in the shared runtime: `path → {mtime, size, sha1, ranges read, round}`.
  - On `read_file` of an unchanged file and an already-read range, return a short stub instead of the content: "You read lines X–Y of this file in round N and it has not changed since. Use what you read; ask for a different range if you need more."
  - The ledger survives folds and is written into the working-memory note, so the model knows what it has seen.
  - **Always serve fresh content** when:
    - the file changed
    - a new range is asked for
    - the model asks twice in a row (it may have truly lost the content)
- **Tests.** Stub on an unchanged repeat, fresh on change, fresh on the second consecutive ask, and the ledger surviving a fold.

### Y6 + O4 + O1 · Shorten the chat less often, keep recent detail, keep the cache warm

- **Today.**
  - Compaction is set by `compactThresholdFor(usageBudget, provider, context)` (~2040, ~2673).
  - The fold (`compactChatToolHistory`) clips tool results.
  - `job-context-cache.ts` keeps the system prompt for 6 hours, and the tool list only grows (`growToolLists`).
- **Change.**
  1. **Later fold (Y6).** Raise the default fold point to ~80% of the model's context. Keep the user setting as the override.
  2. **Append-only.** Never rewrite earlier messages within a segment. A fold produces one summary message and starts a new segment, and everything after it is append-only. This keeps the gateway's byte-prefix cache valid.
  3. **Keep recent detail (O4).** After a fold, keep the last ~15k tokens of turns verbatim next to the summary. The value is configurable, and on small-context models it is capped at 20% of the context.
  4. **Update, don't rewrite, the summary (O4).** A second fold updates the previous summary from the turns since then, instead of summarising everything again.
  5. **Send full history to the summary request (O4)** where the provider caches prefixes, so the summary call reuses the cache.
  6. **Warming (O1).**
     - New setting `warming: off | auto`, **off by default**.
     - When on, KAI sends a "reply OK, do nothing, no tools" request at 90% of the cache lifetime (4 minutes if unknown). It only does this for a conversation active in the last 30 minutes, and never while a run is in flight.
     - On the single-slot gateway, a warm request yields to any real request.
- **Tests.**
  - The fold threshold.
  - The verbatim tail being kept.
  - Summary update vs rewrite.
  - A byte-identical request prefix across two turns.
  - The warming timer: fires once, stops after 30 minutes, skips during runs.

### U5 · Cache and cost on the run line

- Add one muted `--text-xs` segment at the end of `ComposerRunLine`, such as "cache 82% · $0.00". It uses the usage the runtime already reports.
- Hidden when there is nothing to show.

---

## Phase 4 — Edit quality

### Y8 + O5 · Check for errors and format after every edit

- **Today.**
  - A `diagnostics` tool exists (`project-tools.ts` ~543, `type-diagnostics.ts`), and the model can call it.
  - An `uncheckedEdits` flag (~860) tracks edits not yet checked.
  - Nothing runs a check automatically.
- **Change.**
  1. **Format (O5).** After `write_file`, `edit_file`, `multi_edit` or `apply_patch` succeeds, run the project's formatter on that file only, if one is detected:
     - Prettier or Biome via a project config
     - `gofmt`
     - `ruff format`
     - `rustfmt`

     The formatter is called directly, never through a shell, with a 10-second timeout. Skipped silently if no formatter is detected. Off when `AppSettings.formatAfterEdit` is false (default **on when the project has a config**).
  2. **Check (Y8).** Then run a fast single-file check: TypeScript diagnostics for `.ts/.tsx` using the existing `runTypeDiagnostics` scoped to the file, `ruff check` for Python, `go vet` for Go. Append up to 10 errors to the **same tool result**, so the model fixes them in the same step.
  3. A clean check clears `uncheckedEdits`.
- **Tests.**
  - The formatter is detected and run.
  - A timeout does not fail the edit.
  - Errors are appended to the edit result.
  - A clean result clears the flag.
- **Risk.** TypeScript diagnostics on large projects can be slow. Cache the program between edits within a run, and skip the check (with a note) if it takes over 8 seconds.

---

## Phase 5 — Recovery

### Y9 + U11 · Hand a stuck model's work to a bigger one

- **Today.** `escalation.ts` only changes the stall notice for weak models.
- **Change.**
  - New `AppSettings.escalationModel`. It defaults to the largest model on the user's own gateway and can be set to none.
  - When a weak model stalls twice (the existing `UNFINISHED_STALL`), KAI continues the same run on the escalation model. It hands over:
    - the plan
    - the working-memory note
    - the read ledger (Y5)
    - the last 15k tokens

    Only own-gateway models are eligible by default, so there is no extra cost. Paid models need an explicit setting.
  - **U11.** One run line: "Handed to {model}: the first model stalled twice." The user can press **Undo handoff** to go back.
  - The run score records both models.
- **Tests.**
  - Fires on the second stall only.
  - Never to a paid model unless that is enabled.
  - Plan and memory carried over.
  - Undo returns to the original model.

### O2 + U7 · Undo/redo of chat and files together, with the prompt restored

- **Today.** Checkpoints exist. Restoring the prompt for editing does not.
- **Change.**
  - Snapshot the changed paths before and after each model step. Reuse the checkpoint store.
  - **U7.** Hovering a reply shows **Undo to here**. This stages the rollback: files are restored and the user prompt that led to it goes back into the composer.
  - Sending the edited prompt commits the rollback. **Redo** (or `Ctrl+Shift+Z`) cancels it.
  - Refuse and explain when files changed outside KAI since then. Never silently overwrite.
- **Tests.**
  - Files restored.
  - Prompt restored.
  - Redo restores both.
  - Refuses on an outside change.

### U6 · Reopen closed chats and drafts

- `Ctrl+Shift+T` reopens the last closed conversation tab or draft, including attachments. Kept for 7 days.
- An undo toast appears after closing.

---

## Phase 6 — Navigation

### U1 · One model picker

- `ModelChoiceMenu.tsx` becomes **Favorites** (pin with a star) → **Recent** (last 5) → **All**, grouped by provider as today.
- Each row shows the effort and the measured tier (from Y1) as small muted text.
- Typing filters the list.

### U2 · Command palette

- `Ctrl+K` opens a palette over pages, actions (from `composer-commands.ts`), models, and recent conversations. It uses fuzzy matching and the `Dialog` primitive.
- Actions that are rarely used in headers move here (supports U15).

### U3 · Home search across all chats

- A search box on the History page searches conversation titles and first messages across all projects.
- Filter chips: **Running · Needs you · Recent**, using the R7 colours.

### U4 · HTML and Markdown preview inside KAI

- `.html` and `.md` files open in a rendered preview pane with a **Full width** toggle, which persists.
- HTML loads in a sandboxed `webview` with no node integration. Local assets resolve relative to the file.

---

## Phase 7 — Extras

### O6 + U12 · References

- New `AppSettings.references: { name, path | gitUrl, description }[]`. A project can add its own in `.kai/references.json`.
- In the composer, `@` offers references as chips. An attached reference adds a short note to the prompt ("Reference `docs`: <description>, at <path>"), and read tools may read inside it.
- Paths outside the project are read-only, and git references are cloned shallow into KAI's data folder.

### U8 · Rebindable send and newline keys

- A Settings → Shortcuts section with send and newline bindings. Options: Enter / Ctrl+Enter / Shift+Enter.

### U16 · Accessibility

- Focus is shown with a surface tint plus an outline offset for keyboard users only (`:focus-visible`).
- Every `IconButton` requires an `aria-label` (TypeScript-enforced).
- Reduced motion comes from R6.
- An audit pass with axe on the preview harness.

### O7 + O8 · Permission rules and a policy layer — **needs the user's sign-off**

- **O7.** Ordered rules `{action, resource glob, effect: allow|ask|deny}`, where the last match wins. They would unify the current separate allowlists (git, run-on-its-own, command blocks).
- **O8.** Binary deny-only policies (`provider.use`, `mcp.use`, `tool.use`, `skill.use`) that never prompt and always override modes.
- **Constraint.** The phone gateway allowlist is default-deny, and adding a channel is the user's decision. Do not touch it without that decision.

---

## Later (not scheduled)

- **O3 · Persistent mode.** An explicit "keep going until verified" switch for strong models. It could be the strong-tier variant of Y2/Y4.
- **O9 · Nested subagents and session-to-session messages.** Would give Crew helpers their own helpers. Needs a design round on the single-slot gateway first.
- **U14 · Clear out legacy CSS.** Remove dead classes from `styles.css` page by page, whenever a page is touched.

---

## Out of scope

- Rewriting KAI in Rust or moving to Tauri. A small Rust process daemon may be considered later if profiling points at process management.
- A GUI plugin SDK.
- Code Mode automations.
- Enterprise features (SSO, SCIM, billing).

---

## Order at a glance

| Phase | Items | Visible? | Size |
|---|---|---|---|
| 0 | Y10, U10, screenshot baseline | Usage card | S–M |
| 1 | R1–R7 tokens + remap, R3–R5, U15, U13 | Whole app | M–L |
| 2 | Y2 (merge then wire), Y1 + U9, Y3, Y4, Y7 | Settings row | M |
| 3 | Y5, Y6 + O4 + O1, U5 | Run line | M |
| 4 | Y8 + O5 | Tool results | M |
| 5 | Y9 + U11, O2 + U7, U6 | Run line, hover menu | M |
| 6 | U1, U2, U3, U4 | Picker, palette, History, files | M |
| 7 | O6 + U12, U8, U16, O7/O8 (sign-off) | Composer, Settings | M |

After every phase: fast suite and both typechecks green (known failures excepted), screenshots checked by eye, one push, package, a temp-profile launch, install, and a hash check. The user then reruns a real task on the gateway, and the nightly bench shows whether the scores moved.
