# KAI Run Failure — Investigation Report

**Date:** 2026-12-10 · **Mode:** read-only investigation, no code changed.
**Failure as observed:**
1. The Architect (`deepseek-flash`) "did not return a readable brief", so the raw task was used as the brief.
2. Earlier in the run, cloud supervision redirected the Implementer to pause for approval, then stopped the run with *"No allowed files, acceptance checks, or implementation plan are defined"*.
3. Supervision also stopped an earlier turn for "writing no file in twelve tool rounds".

---

## 1. Where the messages come from

| Message | File | Line |
|---|---|---|
| `…did not return a readable brief, so the task itself is the brief.` | `apps/desktop/src/main/architect-loop.ts` | 1242–1244 |
| Same message (Auto-session path) | `apps/desktop/src/main/auto-session.ts` | 873–875 |
| `Cloud supervision stopped this turn: …` | `apps/desktop/src/main/direct-provider-runtime.ts` | 1816 (Responses API path), 2227 & 2268 (reply-cutoff paths), 2458 (chat-completions path), 2742 & 2840 (Anthropic-style path), 3075 (Gemini path), 3646 (`supervisorStopText`) |
| `No allowed files, acceptance checks, or implementation plan are defined` | **NOT FOUND in the codebase.** Searched the whole workspace for this string and for `No allowed files`, `allowed files, acceptance checks`, `acceptance checks` — no literal match. It is the cloud reviewer model's own generated text, carried in `supervisionDecision.instruction` (trimmed and truncated to 600 chars at `cloud-supervision.ts:160`) and interpolated into the error at the sites above. |  |

---

## 2. How the Architect's reply is parsed

**Parsing chain** (`architect-loop.ts`):
- `coach.plan()` — lines 778–797: builds the plan prompt, runs the Architect read-only (`ask()`, lines 731–763), then `parseBrief(answer.output)`.
- `parseBrief()` — lines 129–134: `extractJsonAfter(output, ARCHITECT_BRIEF_SENTINEL)` then a `lenient(architectBriefSchema).safeParse`.
- `extractJsonAfter()` — lines 99–127: finds the **last** occurrence of the sentinel, then the first balanced `{…}` **after** it. Never reads JSON out of prose.
- Sentinel: `ARCHITECT_BRIEF_SENTINEL = '<<KAI_BRIEF>>'` — `packages/contracts/src/architect.ts:166`. The prompt (`planPrompt`, `architect-loop.ts:291–303`) tells the model to end its reply with `<<KAI_BRIEF>> {shape}` and "write nothing after it".
- Schema: `architectBriefSchema` — `packages/contracts/src/architect.ts:110–146`. `.strict()` object; **required:** `goal` (1–2000 chars) and `doneChecks` (min 1 item). `files`/`avoid` default to `[]`. `lenient()` (`packages/contracts/src/lenient.ts:17–31`) only strips unknown keys — missing `goal`, empty `doneChecks`, wrong types, or unbalanced/invalid JSON all still fail.
- `deepseek-flash` matches the `LIGHT_TIER` regex (`flash`) in `packages/contracts/src/architect.ts:264–267`. `isPlanningGradeModel()` returns false for it — the code comments call light-tier models "a poor choice to plan or review with", but it is "a hint for sorting and badges, never a gate". So KAI knowingly allows a flash-tier model as Architect.

**What happens when parsing fails** (`plan()`, lines 778–797):
1. One retry with a firmer prompt ("Your last reply had no `<<KAI_BRIEF>>` line…", lines 785–791).
2. If the retry also fails: `fallbackBrief(task)` — lines 217–225 — which is `{ goal: raw task (≤2000 chars), files: [], avoid: [], doneChecks: ['The task is fully done as the request describes it…'] }`.
3. The run continues with `readable: false`; the log line from §1 is recorded. **No further attempt, no model switch, no human question.**

**Is the raw reply logged?** No. `plan()` discards the unreadable output entirely:
- The unreadable-**verdict** path keeps the last 600 chars of the reply as a correction (`architect-loop.ts:861–868`), and Crew keeps raw replies (`crew-runner.ts:1551`), but the unreadable-**brief** path logs nothing about *why* parsing failed and never surfaces the reply text.
- The reply does live on in the conversation transcript (the Architect run is a normal agent run persisted through `ipc.ts`), but the run log itself gives no diagnostics. This is the main reason the failure can't be diagnosed after the fact.

**Output token limit:** `OUTPUT_TOKEN_BUDGET = 32_768` (`direct-provider-runtime.ts:573`), with `OUTPUT_TOKEN_BUDGET_FALLBACK = 8_192` (line 574) re-tried when the provider rejects the budget (`outputBudgetRejected`, lines 631–633; DeepSeek Anthropic-endpoint retry at lines 1515–1533). Defaults apply to `runChatCompletions` (line 2560) and the Anthropic path (line 3365). 32k is ample for a brief, so truncation is an unlikely cause — though a reply truncated before the sentinel line would parse as null the same way.

---

## 3. How cloud supervision works

**Wiring** (`ipc.ts:2985–3045`): for API runs on own-hardware builders with supervision not off, a `RuntimeSupervisionCall` is built. Each "look" assembles `supervisionPrompt` (`cloud-supervision.ts:232–252`) from:
- `task` — the run's task text (+ person guidance), 900 chars;
- `acceptance` — **only** `request.taskScope?.checkCommand` (ipc.ts:3001–3003). `taskScope` is populated only for queued tasks (`task-queue.ts:801`); a normal split run has none → the line renders empty;
- `files` — `request.taskScope?.allowedFiles ?? selectedPaths` (ipc.ts:3002) → empty for a normal run with no selected paths;
- `plan` — the `update_plan` call arguments **from the current round only** (ipc.ts:3006) → empty in rounds where the builder didn't call `update_plan`;
- recent calls/results (2 000 chars, redacted), changed files, and the trigger `reason`.

The cloud reply is parsed by `parseSupervisionReply` (`cloud-supervision.ts:203–210`): exactly one JSON object `{action: continue|redirect|stop, instruction}`. Unparseable → `null` → the builder carries on unchanged.

**When a look happens** (`CloudSupervisionObserver`, `cloud-supervision.ts:54–146`):
- After every tool round (`afterToolRound`, line 89) and after loop/truncation reply cutoffs (`afterReplyCutoff`, line 146).
- Triggers (`supervisionTrigger`, lines 212–221): first `update_plan` written; 3 tool rounds without a plan; then a 180 s cooldown; then warnings.
- Warnings (lines 110–115): same tool call ×3, same tool result ×3, same check failure ×2, **`rounds − lastWriteRound ≥ 12` → "no file write in twelve tool rounds"**, or no write for 10 minutes.
- Look budget: default 6 (`cloud-supervision.ts:79`), overridden by `settings.cloudSupervision.mostLooksPerTask` (ipc.ts:3038). After the limit, no more looks.
- Each look costs a full cloud-model call, gated by `maxCostUsd` (ipc.ts:2997, 3036–3037) and a 120 s timeout (line 78).

**When it redirects vs stops:** the observer itself never decides — it only assembles the prompt. The **cloud model** returns `continue`, `redirect`, or `stop`, and the runtime obeys unconditionally (`direct-provider-runtime.ts:1813–1824`, `2455–2466`, `2837–2845`, `3071–3080`). There is no local veto, no quorum, and no minimum evidence required before a `stop` is honored.

**How a stop is applied:** `errors.push('Cloud supervision stopped this turn: …')` + `break`. `runFailure` (`direct-provider-runtime.ts:3813–3825`) turns any non-empty `errors` into `failed: true`. For an implementer-role run, `supervisorStopText` (lines 3643–3648) *also* writes `<<KAI_STUCK>> <instruction>` into the output — but the architect loop checks `built.status === 'failed'` **before** the stuck sentinel (`architect-loop.ts:1290–1293`), so the sentinel is never consumed; the run just fails. Worse, `buildTurn` treats any non-limit failure as transient and **retries the whole turn once** ("The turn failed… Trying that turn once more", `architect-loop.ts:1181–1185`) — so a supervision stop is retried, burning another full turn (and likely another supervision look) before the run fails.

**How an approval reaches the Implementer:** a `redirect` instruction is appended to the live conversation as a user message — `supervisorInstruction()` = `"[Cloud supervisor redirect]\n…"` (`direct-provider-runtime.ts:3641–3642`; applied at lines 1823, 2233, 2465, 2844, 3079). The Implementer then asks the person via the `ask_user` tool (`direct-provider-runtime.ts:4405–4447`): an `approval.request` event is emitted, the composer's approval prompt shows the question and options, and the answer returns as the tool result. With no approval channel (unattended run) the model is told "Nobody answered the question…" (line 4440). The supervisor itself "cannot approve anything" and cannot widen the file list (`cloud-supervision.ts:238`).

**How the "no file write" rule treats test-only tasks: it doesn't.** `cloud-supervision.ts:103` detects writes by regex-matching the **tool name** (`/(?:write|edit|patch|create|replace|delete|rename)/i`), and `lastWriteRound` starts at `0` (line 69). A task that only runs tests never calls a write tool, so at round 12 the warning fires unconditionally — even though the builder is doing exactly what the task asked. The same flaw hits any investigate-heavy task that reads for 12+ rounds before its first edit, and any builder that edits via `run_command` (the name doesn't match the regex). The warning is only a *trigger reason* — the cloud model then decides — but the reviewer sees "Why looking: no file write in twelve tool rounds" as the stated reason and, per this run, chose `stop`.

---

## 4. The causal chain of this failure

1. `deepseek-flash` (a tier KAI's own `isPlanningGradeModel` flags as poor for planning) replied without a parseable `<<KAI_BRIEF>>` JSON — twice.
2. `plan()` fell back to `fallbackBrief(task)`: goal = raw task, **`files: []`**, one generic done-check, **no `checkCommand`** (`architect-loop.ts:217–225`).
3. The Implementer's run therefore carried no `taskScope`: no allowed files, no check command (`ipc.ts:3001–3003`).
4. Supervision's look sent the reviewer a prompt with **empty** "Acceptance checks:", **empty** "Allowed files:", and an empty/partial "Builder plan:" — the reviewer correctly concluded the task was unsupervisable and returned `stop` with "No allowed files, acceptance checks, or implementation plan are defined".
5. Separately, the "no file write in twelve tool rounds" warning fired on a task with no (or no yet) writes, and the reviewer stopped that turn too — after first redirecting the Implementer to pause for approval.
6. The raw Architect reply that caused step 1 was never logged, so the root cause (refusal? bad JSON? missing sentinel? schema failure?) is undiagnosable from the run log.

The supervision stop was arguably *correct behavior on bad input* — the real defects are upstream (silent fallback, no diagnostics) and in the warning rule (writes assumed, test-only tasks punished).

---

## 5. Findings and proposed fixes

### F1. Unreadable brief fails silently and degrades the whole run
- **Where:** `apps/desktop/src/main/architect-loop.ts:778–797` (`plan`), `217–225` (`fallbackBrief`), log lines `1242–1244` and `auto-session.ts:873–875`.
- **Cause:** After one retry, an unparseable Architect reply is silently replaced by `fallbackBrief` (empty `files`, generic done-check, no check command). The raw reply and the parse failure reason are never logged, and no model switch or human question is offered — even though KAI already knows the chosen model is light-tier for planning (`packages/contracts/src/architect.ts:264–274`).
- **Proposed fix:** Before falling back, (a) log the last ~600 chars of the unreadable reply and *why* it failed (no sentinel vs bad JSON vs schema error), mirroring what `review()` already does at `architect-loop.ts:861–868`; (b) if the Architect target is not planning-grade, try `coach.nextBuilder`-style escalation to a stronger configured model for the plan; (c) only then fall back, and record in the log that the fallback brief has no file scope so downstream guards (supervision, `acceptFinish`) can expect that.

### F2. Supervision prompt is structurally blind on runs without a task scope
- **Where:** `apps/desktop/src/main/ipc.ts:2999–3009` (prompt assembly), `cloud-supervision.ts:232–252` (`supervisionPrompt`).
- **Cause:** `acceptance` comes only from `taskScope.checkCommand` and `files` only from `taskScope.allowedFiles ?? selectedPaths`; `plan` only from the current round's `update_plan` call. On a normal split run with a fallback brief, all three render empty, and the reviewer is handed a task it cannot supervise — it then stops the run for exactly that.
- **Proposed fix:** Feed the reviewer the brief that actually exists: pass `fallbackBrief`/real brief `doneChecks`, `files`, and `checkCommand` (the architect loop has them) into the supervision prompt, and include the latest `update_plan` from *any* round, not just the current one. When the brief genuinely has no scope, say so explicitly in the prompt ("this run has no file scope; judge progress on the task text") instead of leaving the lines blank.

### F3. "No file write in twelve tool rounds" punishes test-only and investigate-heavy tasks
- **Where:** `apps/desktop/src/main/cloud-supervision.ts:69` (`lastWriteRound = 0`), `103` (write detection by tool-name regex), `110–115` (warning rules), `212–221` (`supervisionTrigger`).
- **Cause:** `lastWriteRound` starts at 0, so a builder that never writes trips the warning at round 12 regardless of what the task asked for. Write detection matches only tool *names* (`write|edit|patch|create|replace|delete|rename`), missing edits made through `run_command` and differently-named MCP tools. A task that only runs tests can never satisfy the rule, yet the rule is presented to the reviewer as the reason for the look — and the reviewer stopped the run.
- **Proposed fix:** Make the warning task-aware: skip it (or reword it to "the builder has made no changes in twelve rounds — check whether the task requires changes at all") when the task/brief contains no write expectation, e.g. when the brief's `files` is empty or its done-checks are check-only. Also count a write when a `run_command` result shows file mutations, or at least when the round's results indicate edits.

### F4. A supervision `stop` is treated as a transient failure and retried
- **Where:** `apps/desktop/src/main/direct-provider-runtime.ts:1813–1818` (and sibling paths) push the stop into `errors` → `runFailure` (3813–3825) marks the run failed; `architect-loop.ts:1181–1185` (`buildTurn`) retries any non-limit failure once.
- **Cause:** The retry path can't distinguish "provider hiccup" from "the supervisor deliberately stopped this". The retried turn starts a fresh supervision observer, so the same stop can recur — doubling cost and confusing the log ("The turn failed… Trying that turn once more" after a deliberate stop). The `<<KAI_STUCK>>` text that `supervisorStopText` writes for implementer runs is also dead code in practice, because `drive()` checks `built.status === 'failed'` (line 1290) before the stuck sentinel (line 1296).
- **Proposed fix:** Mark supervision stops distinctly (e.g. a `supervisionStopped` flag on the result, or a dedicated error kind) so `buildTurn` does not retry them, and so `drive()` can route the stop to the Architect as a stuck/blocker signal (consuming the sentinel) instead of failing the run with a raw error string.

### F5. The reviewer's `stop` is obeyed with no local checks
- **Where:** `cloud-supervision.ts:160` (instruction accepted as-is), `direct-provider-runtime.ts:1813–1818` et al. (unconditional `break`); `parseSupervisionReply` (203–210) validates shape only.
- **Cause:** Any single cloud-model call can end a run. The prompt forbids the reviewer from approving or widening scope (`cloud-supervision.ts:238`), but nothing checks that its `stop` is warranted — here it stopped a run whose only "fault" was KAI's own empty-scope fallback brief (F2).
- **Proposed fix:** Require corroboration before honoring a `stop`: e.g. a second look with the same evidence, or a rule that a first `stop` downgrades to a `redirect` ("state what is missing") unless the same stop reason was already given once. At minimum, surface the stop reason *and* the assembled supervision prompt in the run log so the decision is auditable.

### F6. (Minor) Look-budget accounting can exhaust supervision silently
- **Where:** `cloud-supervision.ts:79` (`lookLimit = 6` default; `settings.cloudSupervision.mostLooksPerTask` at `ipc.ts:3038`), `supervisionTrigger` line 213 (`looks >= lookLimit → null`).
- **Cause:** After the look limit, supervision goes quiet with no notice to the person or the log that the run is now unsupervised.
- **Proposed fix:** Emit one notice event when the limit is reached ("Cloud supervision has looked N times and will not look again for this task").

---

## 6. Verification

- All file/line references above were read directly during this investigation (2026-12-10).
- Searched for `did not return a readable brief` (2 hits), `Cloud supervision stopped this turn` (10 hits incl. tests), `No allowed files, acceptance checks, or implementation plan are defined` (0 hits — recorded as NOT FOUND, §1).
- No files were modified; the only file created is this report.
