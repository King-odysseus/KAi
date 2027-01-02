# KAI Agent Workbench — Updates

## 2027-01-02

### Agents can open and check the apps they build (1.3.97)

- **Electron and Tauri apps** can be started by an agent, which then reads their controls, clicks, types, takes screenshots and reads the page console.
- **Native Windows apps** (Rust, .NET and others) are driven through Windows' accessibility interface. Some toolkits, egui among them, accept clicks but not typing that way.
- **Only apps the agent opened** can be reached, and it can only open them from inside a KAI project. Using your real mouse or keyboard asks you first, once per app.
- Opening an app follows the same safety rules as a terminal command.
- Not yet tried: the real mouse and keyboard, and a real agent using these in KAI.
- **Key files:** `apps/desktop/src/main/app-control.ts`, `app-cdp.ts`, `app-native.ts`, `app-mcp-tools.ts`

### You can send a message while a command-line agent works (1.3.97)

- **Claude chats** read your message, with its pictures, at their next step.
- **Codex, Qwen and other CLI chats** get it with the code writer's answer if they are waiting on one; otherwise they stop after the current step and carry on with your message. Tried with a stand-in only, not yet with the real ones.
- **Queued pictures** are no longer lost before they reach the agent.
- **Key files:** `apps/desktop/src/main/agent-runtime.ts`, `interjections.ts`, `ipc.ts`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall.

## 2026-12-30

### The code writer can edit when the job also asks for tests (1.3.96)

- **A hand-off that mentioned adding tests** had every app-code edit refused when the writer ran on your gateway or another API model: that rule asks a person, and the writer has nobody to ask. The files handed over now count as approved; any other file is still refused.
- **Command-line writers** did not have this rule.
- **Improve works while a run is going.** The wand beside the message box was switched off until the run ended, in the chat, Crew and Build with me.
- **Key files:** `apps/desktop/src/main/direct-provider-runtime.ts`, `code-writer.ts`, `index.ts`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall.

### Claude waits for slow tools, and Qwen gets your tools (1.3.95)

- **Hand-offs to the code writer and long terminal commands** no longer show as timed out in Claude chats. Claude gave up after about a minute; it now waits up to 630 seconds. Codex writer chats go from 290 to the same 630. API chats did not need this; Qwen and Gemini cannot have a writer.
- **Key files:** `apps/desktop/src/main/agent-runtime.ts`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall.

### Claude and Codex chats get the tools you added (1.3.94)

- **Tools you add under MCP servers** (FigCraft, VectorCraft, EffectCraft, Blender) now reach Claude, Codex and Qwen command-line chats with Full access. Only KAI's own tools reached them before.
- Gemini is left out: it refuses a settings file KAI could write for one run.
- They are passed to each run, not written into the CLI's settings. A tool that needs a stored key, one your policies forbid, and (for Claude) one with a working folder are left out.
- **Key files:** `apps/desktop/src/main/cli-user-mcp.ts`, `agent-runtime.ts`, `index.ts`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall.

### Tabs in one project run side by side again (1.3.93)

- **A second tab starts at once** while another chat is working in the same project. It was queued (1.3.90) and before that refused. A short note says both can change the same files. A second window, a schedule and the `kai` command are still refused while the project is busy.
- **Undo, redo and rewind with files wait** while another chat is working in the project: they put the whole folder back, and would take its changes too. Rejecting a single file or change still works.
- **Key files:** `apps/desktop/src/main/ipc.ts`, `apps/desktop/src/renderer/src/App.tsx`, `components/Workspace.tsx`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall.

## 2026-12-26

### Helpers for the code writer, and your gateway takes several at once (1.3.92)

- **The code writer has helpers.** The chat's model is told to list the parts that do not depend on each other, and the writer hands them out. The helpers cannot run commands or delete files. Choosing one agent in the composer gives the writer none.
- **Helpers on your own gateway run side by side.** KAI was still sending it one request at a time. With "No helpers on this gateway" off, the new setting **Requests your gateway takes at once** (4 to start with) says how many.
- **Key files:** `apps/desktop/src/main/gateway-lane.ts`, `direct-provider-runtime.ts`, `code-writer.ts`, `code-writer-brief.ts`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall.

### The writer can draw, chats carry on, and outside tool calls show (1.3.91)

- **The code writer can work in connected tools** such as a design app, not only in files. Add the tool under MCP servers in Settings and give the chat Full access. The chat's model hands work over and checks it with a screenshot.
- **A normal chat with a command-line agent carries on** while its own plan has unfinished steps. It stops after two turns that get nowhere, when you press Stop, when the model asks you something, and checks in after 12 turns.
- **Codex's calls to outside tools show in the chat**, and its commands no longer leave a second card marked Interrupted.
- **Key files:** `apps/desktop/src/main/plan-continue.ts`, `code-writer.ts`, `code-writer-brief.ts`, `direct-provider-runtime.ts`, `agent-runtime.ts`, `ipc.ts`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall.

### A box for each hand-off, and follow-ups that wait their turn (1.3.90)

- **Each hand-off has its own box where it happened.** A correction sent back appears further down, under the text that sent it. A box is also kept if KAI closes part way.
- **Follow-ups ask where to run:** Continue here, or Start in a new tab.
- **Follow-ups that never ran:** KAI refused them while another chat was working in the same project, leaving an empty tab. They now wait and start by themselves, as do typed messages.
- **The raw `FOLLOW_UP:` lines** no longer show in replies.
- **Key files:** `apps/desktop/src/main/code-writer.ts`, `ipc.ts`; `apps/desktop/src/renderer/src/App.tsx`, `components/Workspace.tsx`, `transcript-order.ts`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall.

### The code writer's box stays with its request (1.3.89)

- **Each box sits under the message that asked for the work** and moves up as you carry on. It was pinned under the whole chat.
- **Checks follow the files.** In a project with a React app in a subfolder, KAI ran only the top-level tests. It now runs that folder's typecheck and tests, or its build, too.
- **"Not checked" after a passing check is fixed.** A turn that committed its work looked unchecked, and notes files counted against it.
- **Key files:** `apps/desktop/src/main/code-writer.ts`, `verification.ts`; `apps/desktop/src/renderer/src/components/Workspace.tsx`, `CodeWriterCard.tsx`; `packages/contracts/src/verification.ts`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall.

## 2026-12-25

### A code writer: your gateway writes, the model you chat with checks (1.3.88)

- **Pick who writes the code** under "Code writer" in the composer's options: Off, your gateway or another local model, a signed-in command-line agent (Claude, Codex, Qwen and the rest), or a cloud API you have a key for, each with a choice of model. With it off, saying "use the gateway to write this" still works for one message. It works for Claude, Codex and API models, with Edit files or Full access.
- **KAI runs your typecheck and tests after each piece** and gives the main model the real results. A check the writer broke goes back to the writer first, up to twice. What already failed before is not blamed on it.
- **The hand-off is a form** (goal, files, what must not change, when it is done). A vague one is refused.
- **Undo any piece.** KAI saves a point first, untracked files included, and asks if a file changed again since. Files Git ignores are not covered.
- **One line at the end says who used what.**
- **It learns per project.** A mistake corrected twice is added to the writer's instructions; a kind of work it mostly gets wrong is suggested back to the main model.
- **A paid backup is only ever offered.** If the gateway cannot be reached, KAI asks before using another model, and never does on its own.
- **Not in** the Architect split, Crew, Build with me or Autopilot, which choose their own writers.
- **Key files:** `apps/desktop/src/main/code-writer.ts`, `code-writer-brief.ts`, `code-writer-store.ts`, `code-writer-cli.ts`, `terminal-mcp-host.ts`; `apps/desktop/src/renderer/src/components/CodeWriterCard.tsx`; `packages/contracts/src/code-writer.ts`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall.

### The Architect review can no longer send good work round in circles (1.3.87)

- **An approval is never lost over its form.** Three in ten saved reviews could not be read, from every model, mostly because of a `null` in an unused field or a sentence over a length limit. Those are now mended. A test replays the shape of 360 real replies.
- **An unreadable review never goes to the builder.** KAI says what was wrong and asks again, then asks another model in the split, then asks you. Before, scraps of the review were sent as "fixes".
- **Models KAI calls directly give the verdict through a form** (`submit_verdict`), and are told at once if it does not fit. Command-line agents still write it as text.
- **The reviewer sees the work.** It gets the builder's whole report, the step rule first, and only what this work changed. Before, it read the last 2,500 characters and the first 30 uncommitted files, and asked for things that were already there.
- **The finish line does not move.** What passed stays passed until its file changes, and new points raised in a later review are listed for you at the end instead of being added to the plan.
- **An approval clears the count of earlier failures.** The run asks you when nothing new is getting done, not because of trouble in steps already approved.
- **A stronger model gets one turn** when a local builder is stuck, before you are asked: the Fallback, or else the Architect's model.
- **A model reviewing its own work is a last resort, and is said.** The split warns when the Fallback shares the Architect's account, since both then run out together.
- **The composer fits a small window.** With its options open it ran off the bottom, and the last rows could not be reached. The options now scroll inside the box, and the message, Send, Stop and the status line stay on screen.
- **Key files:** `apps/desktop/src/main/architect-loop.ts`, `architect-reply.ts`, `architect-ledger.ts`, `review-evidence.ts`, `auto-session.ts`; `packages/contracts/src/forgiving.ts`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall.

### The Architect loop moves forward instead of going round (1.3.86)

- **A run could repeat one finished step until it asked you.** A step already done from an earlier round changed nothing, was sent back for problems that belonged to other steps, and each new brief started again at step one. A step is now judged on whether its change is in the project, approved steps are never listed again, later problems become later steps, and a correction is judged as its own step.
- **The review fills a checklist.** A "revise" that names nothing wrong counts as an approval, and an unreadable verdict is asked for once more before the work is sent back.
- **On its own** answers the round question itself (finish when the plan is done and nothing changes, carry on twice while work is moving), and the log says why a run is not finishing and what it has cost.
- **Cloud supervision stays on the current step.**
- **Chat:** long notices wrap and fold behind "more", "Latest" and "Your last message" buttons appear when you scroll up, the run line names both models, and the plan shows once.
- **Models:** Claude Fable 5.2, Opus 5.6 and Sonnet 5.6 and the newer Codex models are in the menus; menus also take names from each provider's own list, including Codex's. Settings has **Check for new models**: DeepSeek reads web search results and you pick what to add.
- **Sign-in check:** a slow command-line tool is no longer reported as signed out. The check waits 20 seconds, tries again, and says it could not check.
- **Composer follows Architect and Implementer:** with the split on, the composer shows each role's agent and model, the usage gauge follows the role working now, and the normal Agent choice no longer decides what is shown or checked.

### Usage gauges that say something, and a question before a run on a nearly spent plan (1.3.85)

- **A usage gauge in the composer**, next to the model: a ring with the tightest window, for example "44% Week". It shows for Claude Code, Codex and API runs even before the first reading (grey "–"), turns amber from 80% and red at 100%, and opens the Usage page.
- **Claude Code now shows its percentages.** Claude reports its 5-hour and weekly windows as a list; KAI read only the top line and so stored Claude with no number.
- **Plan and API limits redone:** one card per agent with a ring gauge, a Plan or API tag, and aligned rows (window, bar, "31% used", reset time). Claude Code and Codex always have a card ("No reading yet" until their first run). A window that has reset now says "reset at 07:58 · updates after the next run" instead of vanishing.
- **Before a run on a nearly spent plan**, the composer asks: "Codex has used 92% of its 5h allowance. It resets 14:02." Start anyway, or cancel and switch agent. It asks once per window and never blocks.
- **Usage page tidied:** the unpriced-runs note sits inside the page instead of clipped at the edge, the page has room at the bottom, and token totals read in billions (23.1B, not 23141.6M).
- **Key files:** `apps/desktop/src/main/provider-usage.ts`; `apps/desktop/src/renderer/src/components/UsageView.tsx`, `UsageRing.tsx`, `provider-usage-view.ts`, `Workspace.tsx`, `ui-upgrade.css`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall.

### How much of your plan and API allowance is left (1.3.84)

- **Plan and API limits** at the top of the Usage page. Codex shows its 5-hour and weekly windows from its own session log, Claude Code shows the windows it reports while it runs, and API providers show the requests and tokens left from the rate-limit headers on each reply. Each window has a bar, a reset time and when it was last read; amber from 80%, red at 100%.
- **Balances where the provider tells us.** DeepSeek and OpenRouter keys show the money left on the key (read at most once a minute, or with Refresh). Anthropic and OpenAI have no balance endpoint, so the budget limits still estimate spend for those.
- **A usage chip in the composer**, next to the model, shows the selected agent's tightest window (for example "Codex 12% · 5h"). It appears only once there is a reading, and opens the Usage page.
- Readings from runs through the proxy are not recorded: their limits belong to the proxy's key, not your plan.
- **Key files:** `apps/desktop/src/main/provider-usage.ts`, `agent-runtime.ts`, `direct-provider-runtime.ts`, `ipc.ts`; `packages/contracts/src/provider-usage.ts`; `apps/desktop/src/renderer/src/components/UsageView.tsx`, `provider-usage-view.ts`, `Workspace.tsx`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall.

## 2026-12-24

### Keep going until it passes, helpers of helpers, and policies on command-line runs (1.3.83)

- **Command-line agents follow your policies.** Command-line Claude gets your tool and MCP policies as blocks it understands, even in bypass mode, and your path rules as edit blocks. A provider policy stops any command-line run before it starts. Codex, Qwen, Kimi and Gemini cannot switch tools off one by one, so while a tool or MCP policy is set they refuse to start and say why.
- **Keep going until it passes** (Settings → Run automation, under the automatic check). Fixes continue past the round count, which becomes how often KAI reports progress. A run ends on a pass or Stop, or when it stops making progress: a fix that changed nothing with the same failure, two fixes in a row that changed nothing, or three rounds whose failure never changed.
- **Helpers can ask a helper** (Settings → Direct API, off by default). A helper may hand one read-only question to a helper of its own, one at a time and never deeper, and never on a gateway that runs one job at a time.
- **Runs can read the project's other conversations** and ask to leave a note in one. A note never starts a run there, is always put to you, and is refused while a run is on its own.
- **Accessibility:** one heading per page, no skipped heading levels, labelled side panels, and copy buttons whose names match their words.
- **A wider chat on wide screens.** The messages and the message box grow with the window (up to 80rem), as Claude's panel in VS Code does, and never get narrower than before.
- **Crew page tidied.** The title and tabs no longer jump to the centre when you open Chat, the Lead chat uses the same width as the main chat, and the access choice is a compact dropdown on one line with both switches.
- **Lighter styles:** 433 style rules that could never match are gone (about 3,250 lines), with every page checked by eye.
- **Why:** the "what's left" list after the OpenCode round: O3, O9 and U14 in `docs/desktop/OPENCODE_ROUND_PLAN.md`, plus the CLI gaps in O7/O8.
- **Key files:** `apps/desktop/src/main/agent-runtime.ts`, `automation.ts`, `history-tools.ts`, `direct-provider-runtime.ts`, `run-on-its-own-policy.ts`; `apps/desktop/src/renderer/src/components/AutomationSettings.tsx`, `SettingsView.tsx`; the renderer CSS files
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall.

### Your ask rules are never answered for you (1.3.82)

- **A project rule that says *ask* now always reaches you.** Before, a run on its own approved such a call as an "ordinary command", and the safe-command, Auto and build allowances could relax it. Now no later step relaxes your ask, and it is put to you even with Full access.
- **With nobody there, it is refused.** A run on its own, or a crew while you are away, refuses a call one of your ask rules covers and records why. With you there, a crew hands it to you.
- **Command-line Claude follows your command rules.** A deny rule on commands becomes a `Bash(…)`/`PowerShell(…)` block; in an unattended run, ask rules are blocked the same way. Path rules are still enforced only in KAI's own runs.
- The order is unchanged: deny beats ask beats allow, and KAI's own blocks (destructive commands, publishing, the plain commit and push for a run on its own) stay on whatever you write. Settings → Run automation says so under the rules.
- **Why:** O7 in `docs/desktop/OPENCODE_ROUND_PLAN.md`.
- **Key files:** `apps/desktop/src/main/permission-rules.ts`, `direct-provider-runtime.ts`, `run-on-its-own-policy.ts`, `crew-runner.ts`, `agent-runtime.ts`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall.

### Policies: things KAI must never use (1.3.81)

- **Settings → Policies** lists providers, MCP servers, tools and skills KAI must never use. A policy never asks and overrides every access mode, Full access included. A name ending in * matches a prefix (for example `web_*`).
- A forbidden tool is never shown to the model and is always refused; a forbidden MCP server is never connected; a forbidden skill never reaches a run; a run on a forbidden provider stops before any request is sent. Runs through a CLI agent (Codex, Claude, Qwen) are not covered yet.
- **Key files:** `packages/contracts/src/policies.ts`, `apps/desktop/src/main/project-tools.ts`, `apps/desktop/src/main/mcp-runtime.ts`, `apps/desktop/src/main/direct-provider-runtime.ts`, `apps/desktop/src/renderer/src/components/PoliciesCard.tsx`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall.

### The OpenCode round: smarter model handling, undo/redo, references and a calmer UI (1.3.80)

- **One type scale and one chat column across the app.** The API setup banner is aligned, and buttons on the accent colour use the text colour you chose (white stays white). Accent-coloured words are lifted until they are readable on their panel.
- **Each model's level comes from evidence, not its name.** Settings → Model levels shows each model's level and what it is based on (your choice, the nightly benchmark, a quick test, or a guess from its name). *Test* runs the quick check. The level then sets the request effort, which edit tool the model is shown first, and when a turn that only *said* what it would do must be followed by a tool call.
- **Less re-sending and cheaper long runs.** A file the model already read and that has not changed comes back as a short "unchanged" note. Long local runs fold later and keep the latest steps word for word. The run line shows cache use and cost ("cache 82% · $0.04"). The own gateway's prompt cache can be kept warm while you are away (Settings → Direct API, *Keep the gateway's cache warm*, off by default).
- **Format and check after each edit.** After a model changes a file, KAI runs the project's own formatter (Prettier, Biome, gofmt, ruff, rustfmt) and a quick type check, and reports any errors with the edit so the model fixes them at once. Two switches in Settings, *Format after each edit* and *Check after each edit*, both on.
- **A stalled weak model hands off to a stronger one**, once, when you name one in Settings → Direct API (*Hand a stuck model's work to*); a paid model is used only if you switch on *Allow handing over to a paid model*.
- **Undo a turn with its request back in the box, then redo it.** After *Undo turn*, a Redo button (Ctrl+Shift+Z) puts the changes back, as long as the files have not changed since.
- **Reopen a closed conversation tab** with Ctrl+Shift+T, the Reopen button that shows for a few seconds, or *Reopen Closed Conversation* in the command palette.
- **Model picker:** star your favourites, see your last five models first, type to filter, and see each model's level in quiet text.
- **History search** looks at the project name and the first message too, with *Running*, *Needs you* and *Recent* chips.
- **File preview:** Markdown files show formatted, and any preview can take the full width.
- **Choose your send key:** Enter, Ctrl+Enter or Shift+Enter (Settings → Keyboard shortcuts). Every message box follows it and says which keys to use.
- **References:** folders and repositories a model may read but never change, added in Settings → References or a project's `.kai/references.json`. Type @ in the composer to attach one. A git address is cloned, shallow, the first time it is listed.
- **Accessibility:** a keyboard-only focus outline everywhere (a mouse click still shows none), and the problems an axe pass found are fixed.
- **Not built yet:** O7 (folding the separate allowlists into the permission rules). O8 followed in 1.3.81. The phone gateway allowlist is unchanged.
- **Why:** `docs/desktop/OPENCODE_ROUND_PLAN.md`, Phases 1–7.
- **Key files:** `apps/desktop/src/main/model-evidence.ts`, `request-effort.ts`, `forced-tool.ts`, `read-ledger.ts`, `cache-warmer.ts`, `edit-aftercare.ts`, `escalation.ts`, `checkpoint-redo.ts`, `references.ts`; `apps/desktop/src/renderer/src/custom-colors.ts`, `closed-tabs.ts`, `history-filter.ts`, `model-picks.ts`, `send-key.ts`, `components/ui/OptionMenu.tsx`, `components/ReferencesCard.tsx`, `design-system.css`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall.

### Nightly benchmark with kept scores (1.3.79)

- **The model benchmark can now run every night.** Settings → Automation → Model benchmark has an *Every night* section: switch it on, pick a time (03:00 by default), and tick which models to test. While KAI is open it runs both task sets for each ticked model, one task at a time, and waits for any run of yours to finish first. Off by default, and a paid provider charges for these runs.
- **Scores are kept for 90 days**, one small record per model per night, with a two-week trend of bars. A night that passes two or more tasks fewer than the model's usual (the median of its last seven nights) is shown in red with the tasks that failed. *Run tonight's now* runs it on demand.
- **Why:** this is Phase 0 of `docs/desktop/OPENCODE_ROUND_PLAN.md`. Later changes to how KAI drives models are judged by these scores instead of a guess.
- **Key files:** `apps/desktop/src/main/benchmark-history.ts`, `apps/desktop/src/renderer/src/components/NightlyBenchmark.tsx`, `packages/contracts/src/automation.ts`

## 2026-12-17

### Hairline border on the message box (1.3.78)

- **The chat message box now has a thin hairline border** across Workspace, Crew (chat and the Lead chat) and Build with me — the shared composer previously relied on a shadow alone. On focus it picks up a faint accent tint on the border. One shared rule (`.kai-composer`), so every composer matches.
- **Key files:** `apps/desktop/src/renderer/src/styles.css`, `apps/desktop/src/renderer/src/ui-upgrade.css`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall. Pending on Windows.

### Lead chat centred, with a prompt enhancer (1.3.77)

- **The Crew → Chat Lead conversation is now centred** — the intro card, the thread, and the message box all sit in a centred column with the composer at centre-bottom, instead of hugging the left edge.
- **The message box has the prompt-enhancer wand** (the same one the Build-with-me composer uses). Type a rough prompt, hit the wand, and it rewrites it more clearly in the box; nothing is sent until you send it. The box locks while it rewrites, and any wand error shows inline.
- **Key files:** `apps/desktop/src/renderer/src/ops.css` (centre the chat column via `align-items: center`), `apps/desktop/src/renderer/src/components/CrewLeadChat.tsx` (wire `usePromptWand` + `PromptWandButton` into the composer).
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall. Pending on Windows.

### Lead chat sits at the bottom, like the workspace (1.3.76)

- **The Crew → Chat Lead conversation now reads like the main composer workspace.** The message box is pinned to the bottom of the panel and the conversation fills and scrolls above it, instead of everything bunching at the top with empty space below. The "Talk it through with the Lead first" intro still shows once and disappears after your first message.
- **Key files:** `apps/desktop/src/renderer/src/ops.css` (scoped the Crew view to a flex column only while the Lead chat is open, via `:has(.crew-lead-chat)`, so the thread grows and the composer stays at the bottom; other crew tabs are untouched).
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall. Pending on Windows.

## 2026-12-16

### Talk to the crew's Lead before it starts (1.3.75)

- **Crew's Chat tab now works before a run exists.** Jump into Crew without going through Project Studio and you can talk the project through with the Lead first: say what you want, the Lead asks a few plain questions, and when it has enough it writes a brief. A "Hand this to the crew" button starts the crew straight from that brief. It uses the same Prompt-Guide model as the pre-plan interview, so it needs that model on; otherwise it says so and you can start the crew the ordinary way.
- **Key files:** `packages/contracts/src/crew.ts`, `packages/contracts/src/ipc.ts`, `apps/desktop/src/main/crew-lead.ts`, `apps/desktop/src/main/ipc.ts`, `apps/desktop/src/main/index.ts`, `apps/desktop/src/preload/index.ts`, `apps/desktop/src/renderer/src/components/CrewLeadChat.tsx`, `apps/desktop/src/renderer/src/components/CrewView.tsx`, `apps/desktop/src/renderer/src/ops.css`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall. Pending on Windows.

### Whole-project tab polish (1.3.74)

- **The "Whole project" tab of Build with me reads as a focused card.** The empty state had an oversized description box and a lot of dead space; the composer is now a sensible height and sits in a bordered "describe your project" card with a clearer lede, so the screen looks intentional before any features are drafted.
- **Key files:** `apps/desktop/src/renderer/src/components/ProjectPanel.tsx`, `apps/desktop/src/renderer/src/ui-upgrade.css`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall. Pending on Windows.

### Editor and board usability: collapsible files, word wrap, board pagination, crew layout (1.3.73)

- **The file list in Learn & Code folds away.** A hide button in the file panel collapses it to a thin rail (with a show button) so the editor can take the full width; the choice is remembered.
- **Word wrap in the editor.** A wrap toggle in the editor toolbar wraps long lines on demand and overrides the global Settings word-wrap switch; the choice is remembered.
- **Project Studio board columns paginate.** A column with more than 15 cards shows 15 at a time with a small "x–y of n" pager, instead of one very long scroll. Drag-and-drop between columns is unchanged.
- **Crew setup is tidier.** The three short optional command inputs (Project check, Run it with, Install it with) sit in a responsive grid that wraps, instead of each taking a full-width row.
- **Key files:** `apps/desktop/src/renderer/src/components/CodeView.tsx`, `apps/desktop/src/renderer/src/components/StudioView.tsx`, `apps/desktop/src/renderer/src/components/CrewView.tsx`, `apps/desktop/src/renderer/src/ops.css`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall. Pending on Windows.

### Popover scroll and Settings nav highlight (1.3.72)

- **The composer's "+" context menu no longer shrinks on scroll.** Scrolling the project-file results inside that menu (an `AnchoredPopover`) used to re-measure the panel from its anchor and collapse it; it now ignores scrolls that start inside the popover, so the list scrolls freely and only an outside/page scroll re-anchors it. (The model/agent pickers got the same fix in 1.3.71; this covers the other popover.)
- **Clicking a Settings category highlights it.** The left nav's highlight is driven by `activeCategory`; a scroll-spy observer kept resetting it to the topmost ("General") header, which — now that Settings is an accordion with one open section — always won and made clicks feel dead. The observer now runs only while searching (where several sections show at once); in normal use the open section is the highlighted one.
- **Key files:** `apps/desktop/src/renderer/src/components/ui/AnchoredPopover.tsx`, `apps/desktop/src/renderer/src/components/SettingsView.tsx`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall. Done on Windows.

### Composer polish, settings grouping and mode persistence (1.3.71)

- **The composer matches the design everywhere.** The send button is the mint accent (it was rendering Flowbite blue), the option-menu triggers are quiet and borderless until hovered, and the box carries the 16px radius and soft shadow from the mockup. This rides the shared composer, so every surface picks it up.
- **Learn's lesson history is a plain list.** The boxed, centred rows are now borderless and left-aligned, with a quiet hover.
- **Suggested follow-ups breathe.** The chip row gained top and bottom padding so the buttons no longer sit flush against the composer.
- **Settings group cleanly and the categories work.** The categories are an accordion — clicking one (including "Design tools", which previously felt dead because the scroll-spy immediately reset the highlight) opens only that one. Switches and buttons that led their row are left-aligned instead of floating to the right edge.
- **Model pickers stop shrinking on scroll.** A two-finger scroll inside a popup menu no longer recomputes the menu off the trigger and collapses it; the list scrolls, and only an outside/page scroll closes it.
- **The mode you picked survives new windows and relaunch.** Agent, execution, route, access, model, style and helpers already carried over; the chosen **connection** (gateway, Direct "my key", a local route) and the **reasoning effort** did not, and snapped back to the gateway default on a fresh window or an app relaunch. They are now remembered with the rest.
- **Key files:** `apps/desktop/src/renderer/src/components/ui/Composer.tsx`, `apps/desktop/src/renderer/src/components/ui/OptionMenu.tsx`, `apps/desktop/src/renderer/src/components/SettingsView.tsx`, `apps/desktop/src/renderer/src/App.tsx`, `apps/desktop/src/renderer/src/styles.css`, `apps/desktop/src/renderer/src/controls.css`, `apps/desktop/src/renderer/src/ops.css`, `apps/desktop/src/renderer/src/workspace-polish.css`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall. Done on Windows.

### Claude Code-style conversation thread (1.3.70)

- **The thread is borderless and quieter.** Per-turn "You"/"KAI" name labels are gone, the user's message is a borderless soft bubble, and the message action buttons (Branch, Rewind, Save to Brain, Save as recipe) reveal on hover instead of sitting on screen all the time. The composer no longer draws a border or colours that border by run state; a run's state now reads as a small coloured dot on the status line, and the box sits on a soft shadow. This change rides the shared composer, so every surface that uses it (Workspace, Crew, Studio, the Lead pane, Learn, Guided Build) picks it up.
- **Tool activity reads as a timeline.** Edit, command and search rows lost their boxed cards and sit on a quiet left rail — red on a failed step — with the type icon as the node. File names in an edit or write row are tinted the theme's gold so the eye lands on what changed.
- **Key files:** `apps/desktop/src/renderer/src/components/ui/Composer.tsx`, `apps/desktop/src/renderer/src/components/ActivityCard.tsx`, `apps/desktop/src/renderer/src/components/Workspace.tsx`, `apps/desktop/src/renderer/src/styles.css`
- **Other OS action:** Rebuild the Windows app (`npm run desktop:package`) and reinstall. Done on Windows.

### Live plan panel, auto-escalation and patch-failure feedback

- **The plan is shown as it changes.** When a run updates its plan, a compact panel renders the current steps and their state, so you can see where the run is without opening the activity timeline.
- **A stuck weak model hands off instead of stalling silently.** Weaker models now carry an "escalate when stuck" trait; when such a run stalls, it emits a blame-free notice that names the model and suggests moving to a stronger one or the Architect, rather than looping.
- **Failed file edits explain themselves.** Every model tier now gets the closest-lines hint when an edit does not match, and a failed `apply_patch` names which operation of how many failed and which files were already applied, so the retry is targeted instead of a full resend.
- **Key files:** `apps/desktop/src/main/model-tier.ts`, `apps/desktop/src/main/escalation.ts`, `apps/desktop/src/main/apply-patch.ts`, `apps/desktop/src/main/project-tools.ts`, `apps/desktop/src/main/direct-provider-runtime.ts`, `apps/desktop/src/renderer/src/components/PlanPanel.tsx`, `apps/desktop/src/renderer/src/plan-items.ts`
- **Other OS action:** Included in the 1.3.70 build above. Done on Windows.

## 2026-11-05

### Follow-up chip row spacing (1.3.69)

- **Suggested follow-ups no longer touch the label.** The row above the composer had no layout rule, so the first suggestion button sat flush against the "Suggested follow-ups" text. It now lays out as a flex row with an 8px gap that wraps cleanly on narrow panes.
- **Dead style rule removed.** A `display: none` rule for the command chip rows in the main stylesheet was dead weight that only worked because a later theme file overrode it. It is deleted; the chip rows keep their normal flex layout.
- **Key files:** `apps/desktop/src/renderer/src/workspace-polish.css`, `apps/desktop/src/renderer/src/styles.css`
- **Other OS action:** Rebuilt the Windows installer (KAI-Setup-1.3.69.exe). Done on Windows.

## 2026-10-15

### Collapsed executable command groups

- **Executable commands no longer crowd out the response.** Consecutive shell commands now sit inside one collapsed summary that shows the command count and whether they finished, failed, are running, or were interrupted. Expanding it preserves each command's existing output and status details.
- **Key files:** `apps/desktop/src/renderer/src/components/Workspace.tsx`, `apps/desktop/src/renderer/src/tool-call-preview.ts`, `apps/desktop/src/renderer/src/styles.css`
- **Other OS action:** Run `npm run desktop:build` after pulling. Done on Windows.

### Viewport-bound workspace dialogs

- **Workspace dialogs now stay inside the visible main pane.** The workspace is anchored to the app's bounded content area, so long conversations cannot move Skills or other shared dialogs below the window.
- **Key files:** `apps/desktop/src/renderer/src/styles.css`, `apps/desktop/scripts/smoke.mjs`
- **Other OS action:** No build is required for the CSS change. Run `npm run smoke --workspace @kai/desktop` to repeat the layout check. Done on Windows.

### Atomic managed-engine staging

- **Engine packaging no longer exposes a half-built Cognitive1 folder.** Engine staging now prepares and validates a private snapshot, blocks overlapping staging jobs, replaces stale locks left by interrupted jobs, and publishes the complete snapshot only after every required file and entry point exists.
- **Key file:** `apps/desktop/scripts/stage-engines.mjs`
- **Other OS action:** Run `npm run stage:engines --workspace @kai/desktop` before the next desktop package build. Done on Windows.

## 2026-09-24

### Editor, Git, terminal, checks and themes

- **A built-in code editor.** The Code page has a file tree that respects
  `.gitignore` and hides binary and huge files, and a Monaco editor (the editor
  from VS Code) that loads only when you open it. Saving keeps a file's line
  endings and BOM, and KAI warns when the file changes on disk after you opened
  it. Turn review can now reject one hunk of a change instead of a whole file.
- **Git and GitHub.** Branches, staging, commit, fetch, fast-forward pull and
  push, with a confirmation before anything is pushed. Pull requests open
  through the GitHub CLI if you are signed in to it; KAI stores no tokens and
  never force-pushes.
- **A terminal panel.** Press Ctrl+` from any page. Run commands in the open
  project with Command Prompt, PowerShell or Git Bash in an xterm.js terminal
  backed by a real PTY. Prompts, `vim`, and other full-screen or interactive
  programs accept input, resize with the panel, and can be stopped.
- **Publishing always asks.** When an API-mode agent runs `git push`,
  `gh pr create`, `npm publish` and similar commands, KAI asks even in Full
  control.
- **Pick the model per conversation.** A Model menu sits next to Agent, Route and
  Autonomy in the composer, and Settings sets a default model per CLI agent. KAI
  passes it to claude, codex, qwen and gemini with `--model`.
- **Two new themes.** Purple follows Shades of Purple (Super Dark) from VS Code.
  Navy is a deeper blue variation. The title-bar button cycles Dark, Navy,
  Purple and Light, and Settings sets one directly.
- **Checks tied to file versions.** Run a test command (or let an agent run one)
  and each changed file is marked verified, failed or stale. Editing a file makes
  its result stale until the check runs again.
- **Recovery, coordination and tasks.** Runs interrupted by a crash show up for
  Resume, recap or Discard and are never resumed on their own. Services that
  crash restart a few times with backoff. An urgent banner, an Active work tab
  and a pre-run conflict warning use the C1 brain, and a Tasks page adds a board,
  reviews, handoffs and a decision log.
- **Search, Brain and diagnostics.** Ctrl+K also searches conversations and the
  brain. Save any answer to the Brain, rate recalled entries, and apply the
  age-based prune only after previewing it. Diagnostics shows service health and
  copies a bug report with keys, tokens and your user name removed.
- **Tray, notifications and updates.** Optional close-to-tray and notifications
  for finished, failed, approval and budget events. Settings can check for new
  releases, download them and install them; the configuration is backed up first
  and nothing installs without you. The build is unsigned, so Windows shows a
  SmartScreen prompt the first time.

### Desktop audit follow-through

- **Direct API providers now cover Anthropic and Google Gemini.** Both use their
  native streaming protocols, bounded project/MCP tools, usage accounting,
  cancellation, and the same approval policy as OpenAI and OpenAI-compatible
  providers. Anthropic Messages and Gemini direct runs have fixture coverage.
- **CLI agents can use the Universal Proxy.** Direct and Proxy routing is stored
  per CLI agent, the route writers are opt-in, and proxy routing is verified
  before launch instead of silently falling back to a direct account.
- **Live runs pause and resume.** CLI processes are suspended and resumed through
  their process tree; API runs pause cooperatively between provider or tool
  steps. Stop still cancels immediately, and no pause survives a crash as a live
  process.
- **Independent project windows are available.** New Window and `Ctrl+Shift+N`
  open another renderer with its own project, conversation, navigation, editor,
  terminal, and run ownership. Settings, credentials and managed services remain
  shared.
- **Workflow loop mode repeats work, check and fix within explicit limits.**
  Rounds, cost and elapsed time are persisted. A failed or limited loop pauses;
  Resume starts the next bounded round and never silently replays completed
  non-loop work.
- **Cognitive1 is registered as an MCP server for CLI agents.** Claude Code,
  Codex, Qwen Code and Gemini CLI receive the authenticated loopback endpoint,
  while unrelated MCP configuration and existing backups are preserved.
- **First-run setup is built in.** Setup checks project selection, CLI/provider
  readiness, credentials, managed services and Brain availability, deep-links to
  Settings, and is dismissed only after the user completes or skips it.
- **Brain search can run by meaning and the brain can sync with Git.** Search
  offers lexical or semantic mode through managed C1. The Brain page can inspect
  repository state and perform explicit init, commit, pull and push actions
  without turning network operations into interactive prompts.
- **Shortcuts are documented and customizable.** A shortcut sheet opens from the
  title bar or `Ctrl+/`; conflicts are rejected, defaults can be restored, and
  saved bindings are shared by every KAI window.
- **Monaco startup only loads supported languages.** The editor API and the
  common language set used by KAI are loaded on demand instead of Monaco's
  all-language entry point. The previous 7.66 MB editor chunk is split into a
  678 KB API chunk and a 1.34 MB editor-engine chunk, with only common language
  chunks emitted.
- **The Learn tutor composer is clearer and more robust.** Its textarea has a
  larger responsive writing area, stronger focus/hover states, stable scrolling
  and resize behaviour, and the selected tutor mode remains visible while the
  panel is used.
- **CLI model presets now use the current families.** Claude, Codex, Qwen Code
  and Gemini CLI offer their newer model IDs alongside legacy aliases, and the
  selected model is visually prominent in the composer menu. The popover is no
  longer clipped by the composer container, so every option remains clickable.
- **Live application preview is built in.** The title-bar preview button opens
  an on-demand side pane. It detects a project's `dev`, `start`, `serve` or
  `preview` script, runs it with a stop control, discovers the local URL from
  the server output, and hosts it in a sandboxed local-only webview. Select
  element mode turns a rendered component into structured context for the
  composer, while console warnings, errors and failed loads appear in the
  inspector beneath the preview.
- **Workspace and editor panes are resizable.** The conversation list, context
  panel, live preview, project files tree and Learning Tutor column can be
  dragged, resized with the keyboard, and reset by double-clicking the divider.
  Widths persist between sessions, and the preview pane starts closed.
- **Agent activity is readable at a glance.** The composer shows whether the
  active run is thinking, reading, editing, checking, waiting for approval,
  paused, blocked or complete, with the last meaningful action and accessible
  pause, resume and stop controls.
- **Review and recovery sit beside the conversation.** Agent change cards open
  expanded, summarize what changed, show verification state, and put Review
  changes, Undo turn and Verification details directly in the transcript.
- **Copilot suggestions are proactive and tutor responses recover locally.**
  Copilot mode requests inline completions after a short typing pause when the
  option is enabled. Minor malformed Learning Tutor JSON, such as a missing
  array comma, is repaired locally before KAI attempts a second paid request.
- **The editor can autosave safely.** Autosave is enabled by default and can be
  configured with a 300-10,000 ms delay in Settings. It debounces per file,
  continues if you switch tabs, keeps `Ctrl+S` immediate, and stops on an
  external disk conflict instead of overwriting the other change.
- **Light mode now covers the Learning Tutor composer.** The prompt textarea
  uses theme colours instead of fixed dark colours, with the packaged smoke
  checking its contrast in Light mode.

## 2026-09-23

### Usage page and budget guardrails

- **A new Usage page shows estimated API spend.** It totals today, this month
  and the open conversation, with a 30-day chart and breakdowns by provider,
  model and conversation. Amounts are estimates from reported token counts and
  known prices, and runs on a model with no known price are listed as unpriced
  instead of guessed. Claude and Codex subscription runs are never counted.
- **Budget limits can warn or block.** Set per-conversation, daily, monthly and
  per-provider daily limits (0 turns a limit off). In warn mode the workspace
  shows an amber banner at 80% and a red one at 100%. In block mode a paid API
  run is refused at 100% before anything is saved or sent, with a message saying
  which limit was reached.
- **Existing settings keep working.** Settings saved before this change load
  with budgets off. Spend is read from stored conversations, so deleting a
  conversation also removes its spend from the totals.

### Composer controls and authoritative Cognitive1 rules

- **Agent, route, and autonomy controls are now functional and readable.** The
  workspace can switch agent harnesses, select Direct or the authenticated
  Universal Proxy route in API mode, and choose Plan, Ask, Auto-edit, Full
  control, or Custom permissions. Workspace menus use an in-app dark dropdown
  with light option text, a mint selected state, and keyboard navigation instead
  of relying on the Windows popup theme.
- **DeepSeek and other API providers are visible in the composer.** API mode
  shows the configured provider and model, including DeepSeek API and
  OpenRouter, and links directly back to provider settings. Saving a provider
  API key now also persists the selected provider, base URL, and model. DeepSeek
  uses the current `deepseek-chat` and `deepseek-reasoner` API model IDs.
- **Desktop migrates the shared C1 brain without starting from scratch.** On
  startup KAI checks the registered project paths and common sibling locations
  for a Cognitive1 `brain` folder, then copies missing entries into the desktop
  brain before C1 starts. Existing files are never overwritten.
- **Conversation context can be compacted without deleting the transcript.** A
  composer control and command-palette action summarize older turns, persist the
  summary and compaction boundary, clear the stale agent session, and send the
  summary plus only newer turns on subsequent CLI or direct API runs.
- **AI Overwatch is configured inside the desktop app.** The C1 settings panel
  can enable Overwatch, choose OpenAI, DeepSeek, or Claude, set the model, base URL,
  credential ID, and auto-reject threshold, and store the provider key in the
  OS vault. C1 restarts automatically when the configuration or Overwatch key
  changes, and the System tab shows readiness, provider, model, and key state.
- **History now uses the full page width.** The conversation search field,
  archive control, and results table stay aligned across wide desktop and
  minimum-width layouts instead of leaving the search box at its browser
  default width.
- **The complete Cognitive1 `Instruct.md` is bundled inside KAI.** The 57-rule
  authoritative document is copied into the app during engine staging and is
  injected before every CLI or direct API run. Project context follows it, and
  the context preview records the bundled source explicitly.
- **Universal Proxy routing now has a real direct API path.** Selecting Proxy in
  API mode sends the request through KAI's authenticated loopback proxy using
  the proxy access token, not the provider credential.
- **Dark and Light themes are both available and persisted.** A title-bar
  toggle switches the full desktop interface immediately, and the Settings page
  includes the theme as an explicit saved preference. Light mode applies across
  the workspace, menus, settings, context, Brain, Proxy, dialogs, and data
  tables while preserving contrast and full-width layouts.

### VS Code extension workbench parity in Desktop

- **The title-bar Search button and `Ctrl+K` now open a native command palette.**
  It exposes the extension command surface directly in Desktop: Workbench,
  Settings, Brain, Proxy, Rules, Workflows, History, Goal, Skills, handoff,
  checkpoint review, raw events, selection context, backups, agent/route/autonomy
  changes, and proxy restart.
- **Composer context matches the extension's `@` workflow.** Desktop supports
  project file search, explicit file and line-range selection chips, Git diff
  context, Brain memory lookup, skills, slash commands, pasted or uploaded
  images, queued prompts, `Ctrl+Enter` steering, and `Shift+Tab` autonomy cycling.
- **Turn checkpoints and raw diagnostics are reviewable in-app.** Each agent
  turn records a Git checkpoint and a `turn.changes` event. Users can review the
  before/after content, restore one file, undo the whole turn, or inspect and copy
  the latest 50 raw fallback events.
- **Agent comparison uses isolated Git worktrees.** Two agents can run on the
  same prompt without touching the live project; the user can open either
  worktree, pick one patch to apply, or discard both.
- **Configuration backup and restore parity is available in Settings.** Backups
  can be created, listed, restored, refreshed, and deleted through typed IPC.
- **Menus no longer lose mouse clicks.** The Agent, Route, and Autonomy popovers
  previously lived inside a horizontally scrolling toolbar that clipped their
  hit area. The toolbar now wraps with visible overflow, so real pointer
  selection works at wide and 960x640 layouts.

### Direct API provider catalog

- **Provider model presets are refreshed to current API families.** OpenAI now
  defaults to `gpt-6-astra` with the current GPT-6 and GPT-5.6 families, while
  DeepSeek, OpenRouter, xAI, Together AI, and Fireworks presets include the
  current flagship, coding, and cost-efficient model IDs.
- **Desktop direct API settings now support OpenRouter and other popular
  OpenAI-compatible providers.** The provider picker includes DeepSeek,
  OpenRouter, Groq, Mistral, xAI, Together AI, Fireworks AI, and a custom
  OpenAI-compatible endpoint alongside the existing OpenAI Responses API.
- **OpenRouter can use any model ID exposed by OpenRouter.** The model field is
  free text with suggestions for popular OpenAI, Anthropic, Google, DeepSeek,
  xAI, Qwen, Meta, and Mistral model IDs. OpenRouter requests include KAI
  attribution through `X-Title`.
- **Chat Completions providers stream text, fragmented tool arguments, usage,
  and errors through the same project, command, approval, and MCP tool loop.**
  Retries, cancellation, measured token usage, multi-turn history, and the
  existing project boundary rules are shared with direct API runs.

### Desktop project tools, approvals, and MCP

- **Direct API runs now execute a bounded provider tool loop.** Up to eight model
  tool rounds can read, search, create, or edit files inside the active project,
  and every result is returned to the model and persisted with the conversation.
  The provider session ID is retained across tool follow-ups and usage is summed
  across rounds.
- **Project boundaries are enforced in the main process.** Paths are resolved
  against the selected project, existing symlinks are resolved before access,
  path escapes are rejected, file reads/searches are size-limited, and create
  operations never overwrite an existing file.
- **File changes use explicit approval.** The desktop shows an in-app approval
  card with the tool and exact arguments. Plan mode denies writes, Ask mode waits
  for approval, Auto-edit and Full allow them, and Stop resolves pending
  approvals without leaving the run hanging.
- **MCP servers are now first-class direct API tools.** KAI uses the official
  Model Context Protocol TypeScript SDK, discovers server tool schemas,
  namespaces tool names by server, applies the autonomy/approval policy, and
  returns MCP results through the same bounded loop. Both local stdio servers
  and remote Streamable HTTP servers are supported. Credential environment
  variables and HTTP headers reference OS-vault IDs, so MCP secrets do not enter
  the renderer or settings file. Server processes close when configuration is
  replaced or the app exits.
- **Settings can configure local and remote MCP servers.** Local servers have a
  command, arguments, optional working directory, enabled state, and an
  `ENVIRONMENT_VARIABLE=credential.id` mapping. Remote servers have a URL,
  credential-backed header mapping, and the same enabled state. Disabled and
  failed servers do not prevent built-in project tools from running.
- **Shell commands now run through a high-risk approval gate.** Plan mode denies
  commands, Ask/Auto-edit/Custom require approval, and Full mode may run them.
  Commands start inside a validated project-relative directory, have a maximum
  runtime, cap captured output, report exit status and duration, and terminate
  the process tree on timeout or Stop.
- **Direct API runs now include a visible, bounded project context.** The context
  panel estimates instruction, recently changed file, skill metadata, and memory
  tokens. Instruction files and selected files are read only from inside the
  project, large files are truncated, path escapes are ignored, and skill
  metadata is indexed without loading full skill instructions into every run.
- **Scoped Cognitive1 recall is reference data, not instructions.** Recall is
  filtered to the active project identity, capped and truncated, and the
  provider-facing context explicitly says remembered content cannot override the
  user request, project instructions, or tool policy.
- **C1 session and handoff state now follows the conversation.** A direct API
  conversation starts a Brain session lazily, records a structured handoff when
  the agent changes, closes the session after a failed run for recovery, and
  closes any remaining active sessions before KAI stops the managed engine.
  These lifecycle events persist with the conversation.
- **Transient provider failures now retry without replaying tools.** Connection
  failures and retryable HTTP statuses use up to three bounded exponential-backoff
  attempts, honor `Retry-After`, and persist each attempt as lifecycle evidence.
  Retries wrap only the provider request, so completed file, command, and MCP tool
  actions are not executed a second time.
- **Verification:** 48 test files and 366 tests pass with one opt-in live test
  skipped by default. Tests cover streaming tool calls, argument validation,
  approval allow/deny paths, path escape and symlink escape attempts, vault-backed
  stdio and Streamable HTTP MCP credentials, read-only MCP policy, malformed
  edits, cancellation, scoped untrusted memory context, session lifecycle,
  handoff normalization, and retry/rate-limit recovery. The rebuilt packaged app
  and the installed `KAI.exe`
  both pass end-to-end smokes where the model calls `mcp_smoke_echo`, KAI invokes
  the configured local stdio and remote Streamable HTTP MCP servers, returns each
  result to the provider, and persists the final reply. The installed command
  smoke also verifies the approval dialog, process execution, stdout capture, and
  provider follow-up. The same installed smoke verifies a populated context
  preview and the context meter. Installer SHA-256:
  `C516DFF9C99A9B6E91EE2D97F8C1667EE3DBA974C6987701920A971D834FD418`.

**Files:** `apps/desktop/src/main/project-tools.ts`,
`apps/desktop/src/main/mcp-runtime.ts`,
`apps/desktop/src/main/direct-provider-runtime.ts`, `apps/desktop/src/main/ipc.ts`,
`apps/desktop/src/main/context-builder.ts`,
`apps/desktop/src/main/cognitive1-client.ts`,
`apps/desktop/src/renderer/src/components/SettingsView.tsx`,
`apps/desktop/src/renderer/src/components/Workspace.tsx`,
`packages/contracts/src/domain.ts`, `packages/runtime/src/atomic-json-store.ts`,
`test/desktop-project-tools.test.ts`, `test/desktop-mcp.test.ts`,
`test/desktop-context.test.ts`, `test/desktop-brain.test.ts`,
`test/desktop-direct-provider.test.ts`,
`apps/desktop/scripts/smoke.mjs`

**Next:** add the remaining provider adapters.

### Desktop direct provider API

- **CLI and API execution are now explicit, separate routes.** The composer has a
  `CLI / API` selector. API runs never silently fall back to an official CLI or
  subscription account, and CLI sessions keep their existing native session IDs.
- **The first direct provider adapter uses the OpenAI Responses API.** It streams
  SSE text into the active turn, records measured input/output token usage,
  resumes follow-up messages with `previous_response_id`, reports provider
  failures, and supports cancellation without deleting persisted turns.
- **Direct API credentials stay in the OS vault.** The Electron main process
  reads the selected credential and sends it only on the provider request; the
  renderer receives capability and status data, never the key or authorization
  header.
- **Settings now configure direct API mode.** Provider, model, base URL, and vault
  credential are validated before a run, and incomplete or unsupported setups
  remain visible instead of falling back to another route. OpenAI is implemented;
  Anthropic, Google, and OpenAI-compatible provider selections are placeholders
  until their adapters are implemented.
- **This first direct-API milestone was text-only.** The project tool loop,
  approvals, and MCP support above now supersede that initial boundary.
- **Verification:** 44 test files and 341 tests pass with one opt-in live test
  skipped by default. The direct-provider fixture verifies streaming,
  credential use, continuation, provider errors, usage, and cancellation. The
  desktop production build and direct API Playwright smoke pass with a local
  OpenAI-compatible SSE fixture; no user API key was required.

**Files:** `apps/desktop/src/main/direct-provider-runtime.ts`,
`apps/desktop/src/main/ipc.ts`, `apps/desktop/src/preload/index.ts`,
`apps/desktop/src/renderer/src/App.tsx`,
`apps/desktop/src/renderer/src/components/Workspace.tsx`,
`apps/desktop/src/renderer/src/components/SettingsView.tsx`,
`packages/contracts/src/agents.ts`, `packages/contracts/src/domain.ts`,
`test/desktop-direct-provider.test.ts`, `apps/desktop/scripts/smoke.mjs`

**Follow-up:** the command tool, Streamable HTTP MCP, context estimates, C1
recall/session recording, and provider retry handling are recorded in the newer
entries above.

### Desktop CLI agents and working direct chat

- **Agent runs can now be stopped from the composer.** While a CLI is working,
  the Send control becomes a Stop control and routes through typed cancellation
  IPC to terminate the active process without deleting the persisted turns.
- **Unavailable agents now show the real setup state.** The selector
  distinguishes sign-in-required from not-installed agents, keeps unavailable
  choices selectable so their guidance is reachable, and offers a refresh action
  after setup changes.
- **KAI can launch the official account flow for an installed CLI.** Claude,
  Codex, Qwen, and Gemini sign-in open in a separate interactive console using
  each vendor's own authentication command. KAI does not collect the account
  credentials; installation remains an external prerequisite with an in-app
  vendor guide link.
- **The desktop composer now runs the selected agent CLI instead of only saving
  the prompt.** New and existing conversations execute through the main process,
  persist the user and assistant turns, keep native session IDs for follow-up
  messages, and surface launch, authentication, or process failures in the UI.
- **All four supported CLIs are detected from the packaged app.** Capability
  reporting checks both the executable version and each CLI's own sign-in status,
  so an installed but unauthenticated agent is shown as unavailable with an
  actionable sign-in hint instead of appearing ready.
- **Direct routes do not modify global CLI configuration.** The desktop runtime
  uses each official CLI's existing account and permissions, runs in the selected
  project directory, and keeps `ask`/`plan` autonomy read-only until explicit
  approval plumbing exists. Proxy routing remains rejected with a clear message
  until that integration is implemented.
- **Verification:** 43 test files and 337 tests pass with one opt-in live test
  skipped by default. The live Codex test passes when enabled. The rebuilt
  installed app detected `claude=ready`, `codex=ready`, `qwen=ready`, and
  `gemini=unavailable` (not signed in), then completed a real installed-app
  conversation through Codex, rendered `KAI_CLI_OK`, and persisted both turns.

**Files:** `apps/desktop/src/main/agent-runtime.ts`, `apps/desktop/src/main/ipc.ts`,
`apps/desktop/src/preload/index.ts`, `apps/desktop/src/renderer/src/App.tsx`,
`apps/desktop/src/renderer/src/components/Workspace.tsx`,
`packages/contracts/src/agents.ts`, `test/desktop-agents.test.ts`,
`test/desktop-agents-live.test.ts`

**Next:** add desktop-driven sign-in and install guidance, then complete the
provider tool loop, approvals, and project tools for Phase 4.

### Standalone desktop foundation

- **A standalone Electron shell now runs independently of VS Code.** The app has
  a sandboxed React renderer, a narrow typed preload bridge, validated IPC, and
  separate main/preload/renderer builds.
- **Projects, settings, conversations, and project preferences persist below
  the app's user-data directory** using versioned schemas and atomic JSON
  replacement. Existing extension data is not imported automatically.
- **Credentials use Electron `safeStorage` only.** KAI reports when OS-backed
  encryption is unavailable and never falls back to plaintext credential files.
- **The desktop workbench includes** navigation, a project picker, resizable
  conversation/context panels, workspace and history views, service status
  shells, settings, redacted diagnostics, and a data-location screen.
- **Verification:** portable and desktop typechecks pass, the production
  Electron build succeeds, all 39 extension/desktop test files pass (319
  tests), and the Playwright Electron smoke test passes at 1440x920 and
  960x640.

**Files:** `apps/desktop/`, `packages/contracts/`, `packages/runtime/`,
`docs/desktop/`, `test/desktop-contracts.test.ts`,
`test/desktop-runtime.test.ts`

**Next:** Phase 3 integrates the pinned full Cognitive1 and Universal Agent
Proxy engines and verifies every parity-register row through packaged
service/API tests.

### Packaged Cognitive1 and Universal Agent Proxy services

- **KAI now packages both pinned engines and their production dependencies.**
  The unpacked Windows app contains Cognitive1 1.0.0, Universal Agent Proxy
  1.9.0, and the KAI-owned proxy launcher. Engine payloads stay outside the
  application source and are written below the app data directory at runtime.
- **Managed services start in isolated child processes.** Start, stop, restart,
  readiness checks, version reporting, log redaction, and bounded forced
  shutdown are handled outside the renderer and use Electron's embedded Node
  runtime instead of a system Node installation.
- **Loopback access is authenticated.** Each service binds a private ephemeral
  port and exposes only a token-protected loopback gateway. Tokens are stored in
  the OS vault, copied through a main-process clipboard action, and can be
  rotated; rotation immediately invalidates the previous token. Vault writes are
  serialized to prevent concurrent startup from losing either service token.
- **C1 Brain and Universal Proxy pages show live state** with version, endpoint,
  authentication status, start/stop/restart controls, and access-token actions.
- **Verification:** 40 test files and 323 tests pass; compile, portable and
  desktop typechecks, production build, `npm audit --omit=dev`, development
  real-engine smoke, and packaged real-engine smoke pass. The packaged smoke
  proves 401 without a token, 200 with a token, rotation rejects the old token,
  and both engines shut down cleanly.

**Files:** `apps/desktop/`, `packages/integrations/`,
`packages/contracts/src/ipc.ts`, `packages/contracts/src/primitives.ts`,
`docs/desktop/`, `test/desktop-integrations.test.ts`

**Next:** implement brain search/management and proxy activity screens, then
close the remaining parity-register rows with service/API tests.

### Native Cognitive1 Brain search and inspection

- **The C1 Brain page now reads live Brain state through the authenticated
  managed-engine gateway.** It shows entry totals, type counts, active agents,
  project count, hunger, signal ratio, noise, duplicates, untagged entries, and
  dead-weight counts without exposing the loopback token to the renderer.
- **Memory can be searched by query, type, tag, and project.** Results show the
  Brain type, title, project, agent, date, tags, status, and structured fields.
  Superseded entries remain hidden according to Cognitive1 recall behavior.
- **Structured fields can be edited in place.** Updates go through typed IPC and
  the main-process client to Cognitive1's `/api/brain/edit-field` endpoint, then
  refresh the visible overview and search results.
- **Verification:** the isolated authenticated-gateway client test passes; the
  full suite passes 41 files and 325 tests; the development and packaged
  real-engine smokes seed a temporary brain entry, search it through IPC, render
  it at 1440x920 and 960x640, update a field, and verify the refreshed value.
  Brain import/export, pin/exclude/delete controls, and proxy activity history
  remain open.

**Files:** `apps/desktop/src/main/cognitive1-client.ts`,
`apps/desktop/src/main/ipc.ts`, `apps/desktop/src/renderer/src/components/BrainView.tsx`,
`packages/contracts/src/brain.ts`, `test/desktop-brain.test.ts`

**Next:** implement proxy activity/history and the remaining Brain
maintenance/import-export controls, then continue closing parity-register rows.

### Native Universal Agent Proxy activity and history

- **The Universal Proxy page now reads live cost, cache, latency, provider, and
  model data through the authenticated managed-engine gateway.** Provider rows
  show circuit state, reachability, success rate, call count, and P95 latency;
  model rows show call, token, and measured-cost totals.
- **Request history is searchable and paginated.** Each record shows status,
  agent, provider, model, latency, and time. Selecting a request opens routing,
  endpoint, retry, fallback, latency-stage, token, cost, and redacted error
  detail. History can be cleared only through an explicit confirmation action.
- **The renderer never receives the loopback token.** Typed IPC and the
  main-process client validate every response before data reaches React, and the
  authenticated gateway strips its token before forwarding to the engine.
- **Verification:** the isolated authenticated-gateway proxy client test passes;
  the full suite passes 42 files and 327 tests; the packaged real-engine smoke
  creates a failed request through the proxy, verifies history and detail
  through IPC, and renders the activity screen with its detail inspector at
  1440x920 and 960x640. The packaged smoke also verifies that Brain, Proxy, and
  Settings content remain full-width at both sizes. Live SSE, replay, broader
  proxy configuration, and the remaining parity rows stay open.

**Files:** `apps/desktop/src/main/proxy-client.ts`,
`apps/desktop/src/renderer/src/components/ProxyView.tsx`,
`packages/contracts/src/proxy.ts`, `test/desktop-proxy.test.ts`

**Next:** continue the remaining proxy configuration/activity parity and Brain
maintenance/import-export controls, then close the remaining Phase 3 rows.

## 2026-09-12

### Cognitive1 execution rules

- **A Rules button now sits in the chat footer** beside Goal and Skills. It
  opens a full panel that loads the authoritative `Instruct.md` file from the
  Cognitive1 project, shows all 57 numbered rules, and supports searching,
  editing, and adding rules.
- **The rule source stays authoritative.** Edits are written directly back to
  `Instruct.md`; KAI does not create a second rule copy. Set
  `kai.executionRulesPath` when the file is not in a sibling `cognitive1`
  repository or `~/.kai/brain/Instruct.md`.
- **Enabled rules apply to every agent.** Normal tasks, handoffs, workflows,
  and comparisons all receive the full Cognitive1 standing instructions and
  session workflow as a prompt preamble.

**Files:** `src/cognitive1/rule-store.ts`,
`src/orchestrator/orchestrator.ts`, `src/orchestrator/plan-runner.ts`,
`src/panel/workbench-view-provider.ts`, `src/panel/workbench.js`,
`src/panel/workbench.css`, `src/extension.ts`, `package.json`

**Action needed:** Run `npm run compile` and reload the extension host.

### Codex-style Goal mode and Skills

- **Goal mode** now stores a durable goal per conversation with three explicit
  parts: outcome, constraints, and definition of done. Every goal-backed turn
  receives that contract, so follow-up prompts and resumed runs do not lose the
  original target.
- **The goal progress row sits above the composer** and supports pause/resume,
  mark complete, edit, and clear. `/goal` opens the editor, `/goal <outcome>`
  pre-fills it, and goals survive saving, reopening a conversation, and app
  restarts.
- **Skills are now first-class KAI context.** KAI discovers `SKILL.md`
  packages from ancestor and user `.agents/skills` directories, shows their
  names, descriptions, scope, and paths in a browser, and accepts `$skill`
  mentions or the `/skills` command. Selected skill instructions are injected
  into the prompt, so the behavior works with every configured agent rather
  than only Codex's native skill runner.
- **Codex-style command affordances** include a slash-command picker for
  `/goal` and `/skills`, `$` autocomplete from the composer, and a compact
  goal row with icon controls.

## 2026-09-11

### Phase 6 memory injection and a locked-down proxy (partial)

- **Relevant memory is now injected into every prompt.** Recall results are
  prepended as a `Relevant memory from past sessions:` briefing built by
  `buildMemoryBriefing()` in `src/core/prompt-builder.ts` — capped at 1500
  characters, and suppressed entirely when recall returns nothing or
  Cognitive1 is disabled, so the agent is never told "No recall results
  found." in place of real context.
- **KAI learns from each turn.** A completed run saves a memory entry via
  `learnFromTurn()`.
  - Caught by this work's own test: it was saving the *memory-augmented*
    prompt — the one KAI sends to the agent — as the memory title, so every
    new memory was just an echo of the last recall. It now uses the user's
    own prompt text.
- **The proxy is no longer an open door on localhost.** It holds your real
  upstream API key, so anything on the machine — or any web page whose
  `fetch()` reaches `127.0.0.1` — could previously ride it. Two locks now
  close that (`src/proxy/proxy-server.ts`):
  - A random token (`randomBytes(24)`, `src/config/proxy-token.ts`), written
    into `~/.claude/settings.json`'s `ANTHROPIC_AUTH_TOKEN` and required back
    on `/v1/messages` as `Authorization: Bearer <token>`.
    - Stored per installation rather than regenerated on each activation.
      KAI only rewrites that settings file just before a proxy-routed run, so
      a fresh window would leave a stale token behind and 401 any agent
      started another way (a `claude` typed into a terminal, say) until KAI
      happened to run one itself.
  - Any request carrying an `Origin` header gets 403 unconditionally —
    that header means a browser context, and no legitimate CLI HTTP client
    sends one. This lock applies even when no token is configured.
  - Both fall back to the previous unauthenticated behavior when no token is
    set, so nothing that worked before breaks. `test/proxy-auth.test.ts`
    (9 tests) runs a real proxy against a fake upstream that records every
    request it receives, so each unauthorized path is shown to return
    401/403 *and* to never have reached the upstream key at all;
    `test/proxy-token.test.ts` (6 tests) covers token persistence.
- **Still to do in this phase**, each as its own session and each starting
  with a short written spike reviewed before any coding: a real ACP JSON-RPC
  client for Qwen/Gemini (replacing the current parser-only adapter), and
  Claude interactive approvals. Codex and Qwen are also not yet covered by
  the proxy token — their config schema for carrying a matching token hasn't
  been verified against a live run.

### Phase 5 workflows and compare in real git worktrees

- **"Plan mode" renamed "Workflow"** in every user-facing label (button
  title, empty-state copy, placeholders) — Claude Code, Codex and Qwen
  Code all use "Plan" for a read-only planning mode, which is what KAI's
  own Phase 2 Plan permission mode now means too; keeping "Plan mode" for
  the multi-step runner would have meant two different things called Plan
  in the same app.
- **Workflow stepper redesign** — a vertical stepper (agent, step label,
  live time/cost, an italic handoff note between steps) replaces the flat
  list. A failed step gets Retry, Retry with ▾ (pick a different agent for
  just that retry — `PlanRunner.retryStep()` now takes an optional agent),
  an inline Edit prompt textarea (replacing a `window.prompt` dialog), and
  Skip.
- **Compare runs in real git worktrees** (`src/orchestrator/worktrees.ts`),
  not the live workspace — each agent gets its own `git worktree add`
  checkout, so neither can see or overwrite the other's edits, and nothing
  touches the user's files until they click "Pick this one" (which applies
  that side's patch via `git apply` and removes both worktrees) or
  "Discard both". "Open worktree" opens a side in a new VS Code window.
  This was previously disabled (Phase 0.8) because it ran both agents
  directly in the workspace at once.
  - Found and fixed a second real cross-platform bug while building this:
    on this machine's Windows git config, `git worktree add`'s checkout
    also silently converts LF to CRLF (the same class of bug Phase 3 fixed
    for checkpoint restores) — every worktree git call now runs with
    `-c core.autocrlf=false`, verified by this module's own tests against
    a real repo.
  - `renderCompareSummary()` — referenced since the original compare-mode
    commit but never implemented (dead code behind a `typeof === function`
    guard, so compare silently showed no summary) — is now implemented:
    per-side result card with elapsed time, file stats, and the actions
    above.

### Phase 4 conversations, multi-turn sessions, and a real Codex parser bug fix

- **Codex parser rewritten against real output.** Ran
  `codex exec --json --sandbox read-only "<prompt>"` for real and found the
  actual event shape (`thread.started`/`item.started`/`item.completed`/
  `turn.completed`) is nothing like what `codex-parser.ts` expected
  (`delta`/`tool_call`/flat `usage`) — every Codex reply, tool call, and
  cost update was silently falling through to `raw.fallback`. Rewritten and
  tested against the real captured session (see the parser's module doc);
  fixtures in `test/codex-parser.test.ts` are copied verbatim from that run.
- **Multi-turn sessions.** Claude's `session_id` (already captured in
  Phase 0) and Codex's new `thread_id` are now remembered per agent for the
  active conversation; a follow-up to the same agent passes `--resume`
  (Claude) / `exec resume` (Codex) instead of starting fresh each message.
  Verified live: asking "what did I just ask?" in a resumed session, for
  both agents, correctly answered from the prior turn.
- **Real handoff context.** A handoff prompt now carries the previous
  agent's actual last reply (capped at 2000 characters) and
  `git diff --stat`, not just the original prompt.
- **Conversation history** (`src/panel/conversation-store.ts`) — every
  turn's events persist to `globalStorageUri/conversations/*.json`. A
  History panel lists past conversations (search, per-agent dots, cost,
  relative time, an unread dot for ones that finished while KAI wasn't
  visible) with rename, fork, and archive; clicking one replays its
  transcript. "New chat" now actually starts a new conversation
  (`orchestrator.startNewConversation()` clears remembered sessions) rather
  than only clearing the visible transcript.

### Phase 3 checkpoints, diff review, and approvals

- **Checkpoints** (`src/orchestrator/checkpoints.ts`) — a `git stash create`
  snapshot taken at the start of every task, without touching the working
  tree. Restoring reads each changed file's exact checkpoint content via
  `git show` and writes it directly with `fs.writeFile`, rather than
  `git checkout` — a real bug this module's own tests caught: on this
  machine's Windows git config, `git checkout` silently re-introduces CRLF
  into an LF file on restore, corrupting it the same way Phase 0's
  diff-applier fix addressed for agent-proposed diffs.
- **Diff summary card** — when a turn ends (including at a handoff pause),
  the orchestrator diffs against the checkpoint and, if anything changed,
  shows "N files changed +A −R" with per-file stats and Review in editor /
  Keep all / Undo all.
- **Review in editor** opens each changed file in VS Code's real diff
  editor via a `kai-checkpoint:` read-only content provider; `KAI: Reject
  This File` reverts just that file from the editor title bar.
- **Rewind to here** — a button on each of your messages restores every
  file that turn touched back to its checkpoint, after confirmation.
- **Real approval cards** — Allow once / Always allow \<title\> / Deny,
  wired through a new `AgentAdapter.respondToApproval()` (optional — no
  current adapter can act on it yet, see Known limitations below) and an
  "always allow" rule set persisted per workspace.

### Phase 2 composer redesign

- **Permission modes** — replaced Review/Auto/Custom with five modes
  matching Claude Code's own: Plan (read-only), Ask before edits, Edit
  automatically, Full access, and Custom (a per-action checklist). Mapped
  to real, `--help`-verified flags: Claude's `--permission-mode`
  (`bypassPermissions` for Full also needs `--dangerously-skip-permissions`
  to take effect) and Codex's `--sandbox`. A stored `review`/`auto` value
  from an older KAI version migrates automatically.
- **New composer** — the three dropdowns are gone. A mode chip and an
  agent/route chip open rich menus (label + description; the agent menu
  shows a Direct/Proxy toggle, model name, and an "Install…" hint for an
  agent that isn't on PATH). Shift+Tab cycles the mode.
- **@ context menu** — search workspace files, add the current selection,
  attach `git diff --stat`, or search memory; each becomes a removable
  chip. An active-file chip tracks the editor and can be excluded without
  removing it. `KAI: Add Selection to Chat` (Alt+K, and in the editor's
  right-click menu) adds a selection chip from anywhere.
- **Prompt assembly** moved server-side into a pure, unit-tested
  `buildPromptWithContext()` (`src/core/prompt-builder.ts`) — one source of
  truth for the exact preamble shape sent to the agent.
- **Queue while running** — Enter during an active run queues the message
  (editable, removable) instead of doing nothing; it sends automatically
  once the run finishes. Ctrl+Shift+Enter stops the run and sends
  immediately ("steer now").
- **Context meter** — a ring in the composer shows the latest turn's input
  tokens against a per-agent/route context-window estimate.
- Paste or drop an image onto the composer to attach it (saved to the
  extension's global storage).

### Phase 1 chat redesign

Reworked how replies render in the Agent Workbench chat, following the
`docs/design/*.dc.html` reference screens.

- **Reply turns** — each reply is now a "turn": an agent-coloured dot and
  name, a route/model chip (e.g. "Proxy · DeepSeek V4 Pro (via proxy)"), a
  live cost chip, and an elapsed timer, instead of a generic bordered bubble.
- **Markdown rendering** (`src/panel/markdown.js`) — replies render fenced
  code blocks (with a language label and a working Copy button), inline
  code, bold/italic, headings, lists, and clickable links (opened via
  `vscode.env.openExternal`, never a raw `href`).
- **Grouped tool calls** — consecutive tool calls collapse into a single
  "Ran N tools" card with a per-tool tally, expandable to see each call.
- **Memory and thinking chips** — a successful recall shows as a "Used N
  memories" chip you can click to see the recall text; a `channel: 'summary'`
  text delta renders as a collapsible "Thought" chip.
- **Message actions** — Copy, Retry (resend the last prompt to the same
  agent), and Continue with ▾ (hand off to another agent, dimming ones the
  Settings capability check reports as unavailable).
- **Unavailable agents** are now greyed out in the agent picker with the
  reason as a tooltip, driven by the `capabilities` message the webview
  previously ignored.
- **Notifications** — a run that takes over 20 seconds, or an approval
  request, shows a VS Code notification with an Open button and an
  activity-bar badge when the KAI sidebar isn't visible; both clear when you
  open it.
- Replaced hard-coded hex colours in the plan-progress and compare-mode CSS
  with `--vscode-*`/`--kai-*` tokens so they track the active theme (Dark
  Modern, Light Modern, and High Contrast all checked).
- Added `getModelName()` to the cost estimator so the reply header and any
  future composer work share one source for per-agent/route model names.

### Phase 0 correctness fixes

- Preserved `/v1` in proxy base URLs while normalizing only Anthropic paths.
- Preserved multi-event parser output and buffered partial agent output lines.
- Passed prompts through stdin, including multiline prompts containing `%PATH%`.
- Restored Claude replies, costs, session IDs, and autonomy permission modes.
- Made diff application exact-match only with CRLF preservation and safe failure handling.
- Hid unfinished compare mode and excluded roadmap/design files from packaged extensions.

## 2026-07-06

### Self-contained proxy and embedded Cognitive1 (v0.3.0)

KAI no longer depends on external servers or scripts. The ClaudeCode-Proxy and
Cognitive1 features are now built directly into the extension.

- **Built-in proxy server** (`src/proxy/proxy-server.ts`) — Full HTTP proxy
  handling `/v1/responses` (Codex Responses API), `/v1/chat/completions`,
  `/v1/messages` (Anthropic Messages API). Translates Responses → Chat
  Completions for non-OpenAI targets (DeepSeek, Groq), with streaming SSE in
  both directions, model mapping, and DeepSeek reasoning round-tripping. Auto-starts
  on activation, reads config from `kai.proxy.*` settings with `claudeProxy.*`
  fallback.
- **API translator** (`src/proxy/translator.ts`, `src/proxy/types.ts`) —
  OpenAI ↔ Anthropic format translator ported from ClaudeCode-Proxy. Handles
  requests, responses, streaming, tool calls, and token estimation.
- **Embedded Cognitive1 default** — `createCognitive1Client` now defaults to
  `EmbeddedCognitive1` using `~/.kai/brain` (file-based JSONL + TF-IDF search).
  External HTTP client is opt-in via `kai.cognitive1Embedded: false`. Added
  `kai.cognitive1Embedded` setting (defaults `true`).
- **KAI-owned proxy settings** — Added `kai.proxy.*` settings to package.json
  (targetBaseUrl, apiKey, defaultModel, modelMap, codexConfig). Proxy reads from
  `kai.proxy.*` first, falls back to `claudeProxy.*`.
- **Codex TOML config** — `CodexConfigWriter.withProxyProfile` now saves original
  `model_provider`/`model` into an inline `[proxy.backup]` table. `restoreConfig`
  restores from that backup, uses `profileName` variable (not hardcoded), and
  detects managed configs by both KAI markers and bare table names (compatible
  with ClaudeCode-Proxy-written configs). Added `escapeRegex` helper.
## 2026-07-05 (later)

### Settings — Upstream Provider and Agent Routing always visible (v0.2.9)
The Proxy section (where you enter your DeepSeek API key for all agents) was
rendered entirely by JavaScript. If the async capabilities probe stalled or JS
failed silently, the user was stuck staring at "Loading proxy status…" with no
way to enter an upstream key. Same root cause as the agent-card blanking fixed
in v0.2.8.

- **Upstream Provider, Agent Routing, Proxy Server, and Provider Overrides are
  now pre-rendered as static HTML** — same pattern as the agent cards. The DeepSeek
  API key input, provider dropdown, model field, Route/Direct buttons, and endpoint
  display are all present in the DOM from the moment the page loads. No dependency
  on the async state message.
- **`renderStaticProxySection()`** method added to `SettingsViewProvider`. Reads
  the current `claudeProxy.*` config (upstream provider, routing toggles, proxy
  port/script) at HTML generation time and produces the full proxy section as static
  HTML, including preselected provider and current route badge states.
- **`renderProxy()` → `updateProxy()`** — the JS function no longer replaces
  `innerHTML`. It only patches dynamic indicators: proxy running/stopped badge,
  upstream key saved-state placeholder, endpoint URLs, and route badge labels.
  The form structure survives regardless of JS state.
- **"Loading proxy status…" placeholder removed** — the `<div id="proxy">` now
  contains `${staticProxy}` directly.


## 2026-07-05

### Auto-find free port for "Open in browser" (v0.2.9)
Port 8000 was hardcoded, so clicking the button a second time (or when something
else was already using that port) would fail with `os error 10048`.

- **Fix:** the button now probes for a free port with `net.createServer` bound to
  `127.0.0.1:0`, then passes the assigned port to `code serve-web`. No more port
  collision.
- Also extracted the serve-web launch into its own `launchServeWeb(port)` method
  for cleanliness.

### Settings pre-rendered + Open in Browser bypasses JS (v0.2.8)
Two structural fixes that make the Settings panel work regardless of whether the
async capability probe completes.

- **Agent cards are now pre-rendered in the HTML.** The `<div id="agents">` container
  is no longer empty — all four agent cards (Claude, Codex, Qwen, Gemini) are written
  server-side from the `AGENT_PROVIDERS` catalog before the webview loads. Every card
  has its text, tags, command input, and API-key input immediately visible. The async
  `state` message only updates the "installed"/"not installed" badge and key-status
  indicator — it never creates or replaces the cards.
- **"Open in browser" now uses a `command:` link** instead of relying on the webview
  JavaScript to `postMessage`. VS Code natively intercepts `<a href="command:kai.openBrowser">`
  clicks, so the button works even if the inline `<script>` is blocked by CSP or fails
  to execute. A new `kai.openBrowser` command is registered in package.json and wired
  to the `SettingsViewProvider.openInBrowser()` method.
- **Error banner** (`window.onerror`) retained from v0.2.7 — any future script failure
  shows a red bar instead of failing silently.

### Settings panel blank — API-key inputs missing, buttons dead (v0.2.7)
**This was the real cause of "buttons don't work / nothing displays."** The Settings
panel's agent cards (and the API-key inputs inside them) are rendered only after the
extension replies to the webview with agent capabilities. That reply could hang
forever, leaving the panel half-rendered and unresponsive.

- **Root cause:** `commandInfo()` probed each agent CLI with `<agent> --version` and
  had **no timeout** — it only resolved on the process's `close`/`error` event. If any
  of `claude`/`codex`/`qwen`/`gemini` existed on PATH but didn't cleanly exit on
  `--version` (e.g. a wrapper waiting on stdin, or an interactive prompt — common on
  Windows with `shell: true`), the probe never resolved. Because capabilities were
  gathered with `Promise.all`, that one hang blocked the whole set, so the Settings
  `state` message was never sent and the agent cards / key inputs never appeared.
- **Fixes:**
  - `commandInfo()` now has a hard **5s timeout** that kills the probe and reports the
    agent as unavailable, so it always resolves.
  - `getCapabilities()` resolves each adapter independently — one failing agent can no
    longer blank the panel.
  - Settings `postState()` falls back to catalog defaults if probing fails, so the
    cards always render.
  - Added a visible error banner (`window.onerror`) in the Settings webview so any
    future script failure is shown instead of failing silently.
- If the **Open in browser** button still does nothing, it's because `code serve-web`
  needs the `code` CLI on your PATH; the button now also passes
  `--accept-server-license-terms` so it won't stall on the first-run license prompt.

### Chat input field not showing / buttons unclickable (v0.2.6)
Fixed the chat composer (message input + Send button + template chips) being pushed
off the bottom of the sidebar and clipped out of view.

- **Root cause:** the scrollable `.chat` area was `flex: 1` with no `min-height: 0`.
  Because a flex item defaults to `min-height: auto`, `.chat` refused to shrink below
  its content height. In the KAI sidebar — where the Agent Workbench view shares
  vertical space with Settings, Engine Room, Memory and Sessions — the pane is short,
  so the un-shrinkable chat area shoved the composer below the visible edge. The input
  and its buttons were rendered but off-screen, so they appeared "missing" and
  couldn't be clicked.
- **Fix:** `.chat` is now `flex: 1 1 auto; min-height: 0` so it shrinks and scrolls
  internally, and `.composer` is `flex: 0 0 auto` so the input row stays pinned at the
  bottom and always visible. `.app` also gets `min-height: 0; overflow: hidden`.
- Tip: you can still drag the "Agent Workbench" section header taller, or use the
  **⤢ Tab** button to pop the chat into a full editor tab.

### Button & display audit fixes (v0.2.5)
Swept every panel button and made sure each has a working handler and that dependent
UI actually renders.

- **Engine Room — Config Backups now load on open.** The panel only requested the
  dashboard on `ready`/`refresh`; the backups list was never fetched unless an
  unrelated state change happened to fire a full refresh. It now loads backups
  alongside the dashboard, so the Refresh button and first open both populate it.
- **Settings — Provider Overrides honor the toggle.** The per-agent override fields
  rendered expanded even when "own backend" was off. They now start collapsed unless
  the override is enabled, and the toggle reads **"Use different provider for …"** to
  match the intended UX.
- **Settings — "Open in browser" no longer hangs on a blank tab.** `code serve-web`
  now runs with `--host 127.0.0.1 --accept-server-license-terms` so the first launch
  doesn't stall on the interactive license prompt before the browser opens.

### Unified proxy configuration in KAI (no more fragmentation)
All proxy/upstream provider settings now live in the **KAI → Settings** tab. You no
longer need to jump into raw VS Code `claudeProxy.*` settings.

- **Upstream Provider** section — set the base URL, API key, and default model for the
  shared upstream (e.g. DeepSeek). Includes a provider preset dropdown
  (DeepSeek OpenAI-compat, DeepSeek Anthropic pass-through, Groq, Moonshot, Together,
  Ollama, LM Studio, Anthropic direct) that auto-fills the URL + model.
- **Per-Agent Backends** — Codex and Qwen can each opt into their own upstream
  (base URL + key + model). When disabled, the agent shares the main upstream provider.
- **Agent Routing** — per-agent Route / Direct buttons plus Route All / Direct All.
  Route rewrites each agent's native config to point at `localhost:<port>`; Direct
  restores the original endpoint.
- **Restart proxy** button added to the Settings panel.
- KAI now reads/writes the same `claudeProxy.*` keys the proxy server consumes, so the
  proxy picks up changes on restart. New keys registered in `package.json`:
  `claudeProxy.targetBaseUrl`, `apiKey`, `apiKeys`, `defaultModel`, `modelMap`,
  `routeClaudeCode`, `routeCodex`, `codexConfig`, `qwenConfig`.

**Anthropic pass-through vs OpenAI-compat:** selecting a URL containing `/anthropic`
(e.g. `https://api.deepseek.com/anthropic`) makes the proxy forward requests natively
without format translation. A plain host (e.g. `https://api.deepseek.com`) triggers
Anthropic→OpenAI translation.



### Provider-first upstream: one key, auto-derived agent endpoints
The Upstream Provider now asks for exactly what matters — pick a provider, enter its
API key — and the proxy auto-routes each agent to the correct endpoint format.

- **Provider preset** now carries per-agent endpoint mappings (Claude → Anthropic
  pass-through, Codex/Qwen → OpenAI-compatible). Picking DeepSeek auto-derives
  https://api.deepseek.com/anthropic for Claude and https://api.deepseek.com
  for Codex/Qwen — no manual Base URL entry needed.
- **Agent endpoints display** shows the derived URLs per agent as read-only,
  with format badges (Anthropic / OpenAI).
- **Saving the upstream provider** now automatically writes the correct
  per-agent base URLs and shared API key to the Codex/Qwen config blocks.
- **Provider Overrides** section simplified — shows the current auto-derived
  endpoint, with the toggle now labeled "Use different provider" and custom
  fields tucked behind it. The override is only needed when switching to a
  completely different provider like real OpenAI.
- **Web UI button** fixed — uses --host 127.0.0.1 --accept-server-license-terms
  instead of the invalid --without-connection-token flag.
### Cleaner Settings: API keys collapsed, provider routing clarified
The Settings panel now reflects how you actually use KAI — agents normally sign in
directly, and the proxy handles per-agent format routing automatically.

- **Agent cards** — the API key field is now hidden behind a collapsed **Advanced**
  toggle. Since most users sign in through their agent account (Direct mode), the
  key field stays out of the way. Click to expand when you need Proxy-mode keys.
- **Upstream Provider** summary now explains that the proxy auto-routes each agent
  to the correct API format: Claude → Anthropic, Codex/Qwen → OpenAI-compat.
  No manual per-agent endpoint config needed when using the same provider.
- **Per-Agent Backends** renamed to **Provider Overrides** with a clear note that
  these are only for switching an agent to a completely different provider (e.g.
  real OpenAI for Codex). The proxy already handles same-provider format routing.
### Live "thinking" status indicator
The chat now shows an animated status line while an agent works behind the scenes —
a spinner, a rotating whimsical gerund (Thinking, Channelling, Conjuring, …), the
latest real activity (tool name / file being edited), and an elapsed timer. It appears
when a run starts and clears when the run finishes.

### Codex MCP recognized
The Codex adapter is now registered with `supportsMcp: true`, so KAI recognizes Codex's
MCP capability (parity with Claude). MCP servers are read from Codex's own
`~/.codex/config.toml` (`[mcp_servers.*]`); add them with `codex mcp add`. KAI's proxy
profile writer preserves existing `mcp_servers` tables when it manages the proxy config.
