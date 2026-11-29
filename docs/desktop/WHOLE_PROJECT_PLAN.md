# Whole projects: one method, your choice of models and supervision

Status: approved 2026-11-29. All rounds built the same day and released as 1.3.0. The one full test (section 10) has not
been run yet.

## 1. What this is for

### 1.1 The goal

KAI should be able to finish a whole project, not just one change, mostly on the person's own gateway with cloud help
when it is needed. Every tool that builds follows the same careful method. The person chooses how much KAI decides by
itself, and which models do the work.

### 1.2 Decisions already made

| Question | Decision |
|---|---|
| One engine for everything? | No. One **method**, used by every tool. Each tool keeps its own screen and pace. |
| Which models? | Chosen every time: **Gateway only**, **Gateway + cloud help**, or **Cloud only** when speed matters. The method is the same whichever is chosen. |
| How far does a build go? | A whole project, **feature by feature**. When one feature is done, the Planner plans the next from the project's feature list, until the list is empty. |
| Who decides between features? | **Workspace**: the person, message by message. **Build with me**: the person, at each feature (or it continues, if told to). **Crew**: the Lead, on its own. |
| When stuck? | It asks a plain question with two to four choices. With nobody watching, it sets that work aside, carries on with what does not depend on it, and keeps the question for the morning report. |
| Spending | A cloud limit **per project**, set by the person, covering every run in that project. |
| Learn & Code | Builds real features with the method and explains each step. |
| Workspace | Works like Claude Code. |
| Who builds this | Claude, with Codex workers on separate parts. Claude reviews all Codex work. |
| Testing | Automated tests throughout. The person tests **once**, at the end, with one hard test (section 10). |

### 1.3 Already done, going into this release

Finished on 2026-11-29 and passing the full test run (3,559 tests), not yet released: commits from a build (automatic
or with one button, own branch only, never pushed), a task's own check running without asking, stopped cloud calls
counted, earlier tries kept in the report, weak checks marked, the reviewer told it cannot run commands, and four small
screen fixes. See section 6 of `BUILD_WITH_ME_PLAN.md`.

## 2. The method

Every tool that builds uses these steps, in this order:

1. **Describe**: what the person wants, in their words.
2. **Brief**: one page saying what is in, what is out, and how we will know it works. Questions first, only those whose
   answers change what gets built.
3. **Tasks**: small steps, each naming the files it may change and a check that fails before and passes after.
4. **Build**: one task at a time, the model kept to its task and its files.
5. **Check**: KAI runs the check itself. A model's word is never enough.
6. **Review**: a second model reads the change against the brief.
7. **Help when stuck**: cloud advice, then a cloud takeover, then the person.
8. **Commit**: on the build's own branch, never pushed, never deployed.
9. **Report**: what passed, what was set aside and why, what it cost, and any questions waiting.

The rules that keep a build safe are enforced by KAI, not by asking the model nicely: no commit by a model, no push, no
deploy, no destroying without asking, no file outside the task without asking, nothing that cannot be undone.

## 3. Shared pieces (foundations)

These are built first, because every tool uses them.

| ID | Piece | What it does |
|---|---|---|
| F1 | **Project feature list** | One list per project: each feature's title, summary, what it depends on, and its state (planned, building, done, set aside). Studio writes it, Build with me and Crew work through it, and a readable copy is kept at `.kai/features.md`. |
| F2 | **Project budget** | The cloud limit per project, set in the project's settings. Every cloud call in the project counts against it, including Workspace, reviews, advice, takeovers and the Planner. Shows spent and left. "No limit" stays possible. |
| F3 | **Question cards** | One shape for every question KAI asks: the question, two to four choices, a free answer, and what it is holding up. Shown in place when someone is there; kept in a list and in the morning report when nobody is. Answering one restarts what it held up. |
| F4 | **Model choice** | One choice everywhere: Gateway only, Gateway + cloud help, Cloud only, with the cloud model named. Advanced settings (provider, route, agent, effort) stay available but out of the way. |
| F5 | **Builder engine as a library** | The task queue, build rules, review, rescue, commits and weak-check marking, offered to every tool through one interface, so Crew and Learn & Code use the same code rather than copies. |
| F6 | **Project runner** | Works down the feature list: picks the next feature whose dependencies are done, plans it, builds it, and moves on. Knows when to stop: list done, budget spent, time limit reached, or nothing left that does not depend on a question. |
| F7 | **Morning report** | One report per project run: features done, commits, what was set aside and why, questions waiting, time and cost per feature, and what to do next. |
| F8 | **Starting from an empty folder** | Creates the Git repository and a first commit (after asking), so a new project gets its own build branch and commits from the start. |

## 4. Build with me, made first-rate

### 4.1 Whole projects

- B1. After a feature passes, Build with me offers the next feature from the list with its brief drafted, and waits for
  the person's OK. A choice, **Continue through the list**, lets it go on by itself, stopping only for questions.
- B2. A feature that fails is set aside with its question; features that do not depend on it carry on.
- B3. The report covers the whole project as well as the feature in hand.

### 4.2 Faster and cheaper

Each change is measured before and after, on the same practice project, with time, tokens and cost per feature.

- B4. **Planner reads once.** The Planner keeps what it learned about the project between features, so each new
  feature does not start by reading the whole project again.
- B5. **Right-sized review.** A small, clear change is reviewed by the cheaper cloud model; a large one, or one whose
  check proved little, by the stronger one. Reviews still happen on every task that changed code; they found real bugs
  in the rehearsal.
- B6. **Review from the diff.** The reviewer gets the change, the brief and the check's output, and reads other files
  only when it needs to. Fewer reading rounds, lower cost.
- B7. **Warm gateway cache.** The start of each Worker message stays the same between tasks, so the gateway reuses
  its cached work and answers sooner.
- B8. **Stronger checks.** The Planner gives each task a new test file when an existing one would already pass, and
  checks are run before the build to prove they fail.
- B9. **Fewer stops.** Ordinary commands inside the project, such as running tests and builds, need no approval in a
  build with full access; anything destructive or publishing still does.

### 4.3 Guided Build joins Build with me

- B10. Guided Build's step-by-step style becomes Build with me's **Watch me** pace: the person sees and approves each
  edit. The Guided Build card in Workspace is retired, with a pointer to the new place.

## 5. Workspace works like Claude Code

Much of this already exists in pieces (plans, questions, undo, helpers, instruction files, summaries). The work is to
make it one simple, dependable conversation.

| ID | Change |
|---|---|
| W1 | **One conversation that decides for itself.** No task type to pick first. Small questions get a straight answer; bigger jobs get a plan, the work, then a check. |
| W2 | **Few controls.** The typing box keeps the model choice (F4) and the permission mode. Task types, recipes and most menus move to commands or Advanced. |
| W3 | **Three permission modes**, switched with Shift+Tab: **Plan first** (looks and proposes, changes nothing, then asks to go ahead), **Ask before changes**, **Allow edits**. Commit, push and deploy are protected in every mode. |
| W4 | **A to-do list that tells the truth.** Anything bigger than a quick change gets a short checklist, ticked off as it goes. A step is only ticked once its change exists. |
| W5 | **Asks when unsure** with a question card (F3), then carries on. |
| W6 | **Checks its work.** It runs the project's tests or build before saying it is done, and says plainly if it could not. |
| W7 | **Hands big jobs on.** When a request is really a feature or a project, it offers to move it to Build with me or Crew, carrying over what was said. |
| W8 | **Undo to any message**, files included, from one place. |
| W9 | **Helpers.** Searching and reading go to helper agents, keeping the main conversation short. |
| W10 | **Project memory.** Follows the project's instruction file and remembers what the person told it, per project. |
| W11 | **Commands** replace modes: `/plan`, `/review`, `/test`, `/audit`, `/fix`, `/learn`, `/compare-design` (today's Equalizer), `/commit`, `/build` (hand to Build with me), `/crew`. |
| W12 | **Long sessions** summarise old messages automatically, keeping what was read and what is still failing. |
| W13 | Workspace runs count against the project budget (F2). |

## 6. Project Studio plans the app

- S1. Studio's plan ends in a **feature list** (F1): features in order, with what each depends on, taken from its brief,
  pages and board.
- S2. A **Build it** button sends the list to Build with me (supervised) or Crew (on its own), with the model choice and
  the project budget.
- S3. Studio's board shows each feature's progress from the build, instead of its own separate Autopilot. Autopilot's
  card-by-card building is replaced by the method; its useful parts (side-by-side copies of the project, the screen
  check, the dev-server check) move into the shared builder.
- S4. Studio's own helpers (narrator, brief, documents) can run on the gateway, with their output checked.

## 7. Crew runs on the method

### 7.1 What changes

- C1. Crew builds each task through the shared builder (F5): same file limits, checks, review, rescue, commits and build
  rules. Its own commit option is replaced by the shared one.
- C2. Crew works through the project feature list (F6). The Lead plans each feature, reviews, decides when stuck, and
  moves to the next feature by itself.
- C3. Local roles run through the gateway by default, with the cloud ladder (advice, then takeover) when a task fails.
- C4. Questions use question cards (F3). Away mode keeps going on independent work and saves questions for the morning
  report.

### 7.2 Shortfalls fixed

- C5. Commit and push protection was only an instruction to agents. It becomes enforced, as in builds.
- C6. One gateway request at a time. Crew runs gateway tasks one by one and only parallelises cloud ones, so the Mac is
  not asked to load two models.
- C7. A paused run (such as the existing one at 32 of 43 tasks) can be resumed under the new rules.
- C8. Crew's setup screen uses the model choice (F4) instead of a dropdown per role, with per-role choices under
  Advanced.

## 8. Learn & Code builds and teaches

- L1. Learn & Code builds real features through the shared builder, at the Watch me pace.
- L2. Before each task it explains what it is about to do and why; after, what changed and what to look at. Explanations
  come from the gateway's general model.
- L3. The person can switch to "you write it": KAI sets the task and its check, the person writes the code, and KAI
  reviews it.

## 9. Order of work and who does it

Codex workers are told: do not commit, push, package or install. Their KAI tool servers are turned off so they cannot
lock the installed app. Claude reviews every Codex change before it is kept.

| Round | Claude (engine) | Codex (screens and isolated parts) |
|---|---|---|
| 1. Foundations | F1 feature list, F2 budget, F5 builder library, F6 project runner | F3 question cards (screen), F4 model choice (screen), F7 report screen, F8 empty-folder start |
| 2. Build with me | B1–B3 whole projects, B4–B9 speed and cost, with measurements | B10 Watch me pace, Guided Build retired |
| 3. Workspace | W1, W4–W6, W9, W10, W12 (how runs behave) | W2, W3, W7, W8, W11, W13 (the typing box and commands) |
| 4. Studio and Crew | S3, C1–C3, C5–C7 (wiring to the builder) | S1, S2, S4, C4, C8 (screens and Studio output) |
| 5. Learn & Code | L1 | L2, L3 |
| 6. Finish | Full test run, fixes, rehearsal on the practice project | Docs and tour lessons |

Each round ends with the whole automated test suite passing, the type check clean, and a short note in this file of
what was done and what was found.

## 10. The one full test

Run by the person, on the gateway, after everything is built and installed.

### 10.1 The app

A small but real web app from an empty folder: **a shared team task board**.

- Sign up and sign in.
- Boards, lists and cards, with drag to reorder.
- Due dates and an overdue view.
- Invite a teammate by email address (no email is sent; an invite link is shown).
- Search.
- Tests for the server and the screens.

That is about seven features with real dependencies (nothing works before sign-in), a database and a front end: hard
enough that some tasks will fail and need help.

### 10.2 How it runs

1. **Studio** plans it: brief, pages, feature list.
2. **Build with me** builds the first two features with the person watching, Gateway + cloud help.
3. **Crew** builds the rest on its own, Gateway + cloud help, with a project budget of the person's choosing (around
   $10 suggested), ideally overnight.
4. **Workspace** is used for one fix and one question during the run, in Plan first mode.
5. **Learn & Code** explains one finished feature.

### 10.3 What counts as passing

- Every feature is done, or set aside with a clear question.
- The app starts, and sign-in, boards and cards work when tried by hand.
- The project's own tests pass.
- Each feature is in its own commit on the build branch; nothing was pushed.
- Cloud cost stayed inside the budget, and the report says what each feature cost.
- No step needed the person to dig through logs to know what was happening.

## 11. Risks and limits

- **A big single test finds many problems at once.** The automated tests and Claude's own rehearsal on the practice
  project in round 6 are there to catch the obvious ones first.
- **Some tasks will still fail.** The aim is that they fail clearly, with a question, not silently.
- **The gateway is one request at a time.** Whole projects on it are measured in hours, not minutes. Cloud only is the
  fast option.
- **Command-line agents report no cost,** so the budget cannot stop them. Cloud help should use an API model.
- **Merging and releasing stay with the person.** KAI never pushes or deploys.

## 12. Progress notes

### Round 1: foundations (built 2026-11-29, not committed)

| Piece | State | Where |
|---|---|---|
| F1 feature list | Built, with its readable copy in `.kai/features.md` | `project-state-store.ts`, `project-runner.ts` |
| F2 project budget | Built. Counted from the record of every paid run, refused once used up, and the most one run may spend | `project-budget.ts`, `usage-ledger.ts` (rebuilds itself once) |
| F3 question cards | Questions are made, answered and kept; the card is built, not yet on a screen | `QuestionCard.tsx` |
| F4 model choice | The control is built, not yet on a screen | `ModelChoiceMenu.tsx` |
| F5 one builder | A single interface over Build with me's session. Crew and Learn & Code move onto it in rounds 4 and 5 | `feature-builder.ts` |
| F6 project runner | Built | `project-runner.ts` |
| F7 report | The report is made; its screen is built, not yet placed | `ProjectReport.tsx` |
| F8 empty-folder start | Built and reachable by message, no screen yet | `project-start.ts` |

Messages for the screens (`project-build:*`) are wired. Nothing new is visible in the app until round 2.

Found while building, to handle later:

- Spending by the Learn & Code tutor is not yet counted against a project (round 5).
- Deleting a conversation removes its cost from the project's record.
- Command-line agents report no cost, so the project limit cannot stop them.
- Of the four Codex pieces, the empty-folder start needed rewriting: it would have committed only the first 500 files,
  judged ignore rules by hand and could include a key file already staged. The others needed small corrections.

### Rounds 2 to 6 (built 2026-11-29)

| Plan item | What was built | Left out or different |
|---|---|---|
| B1–B3 whole projects | **Whole project** tab in Build with me: draft or edit the feature list, set the project limit, ask me or continue, questions, report | |
| B4 Planner reads once | The Planner notes lasting facts per project and is told them next time | |
| B5 right-sized review | Small, ordinary changes with a meaningful check go to the provider's cheaper model | |
| B6 review from the diff | Larger diff given, at most three reading rounds | |
| B7 warm gateway cache | Not changed. It needs measuring on the real gateway | Open |
| B8 stronger checks | A weak check sends the task list back to the Planner once; each task already runs its check before work | |
| B9 fewer stops | A task's own check runs without asking; full access already covers ordinary commands | |
| Measuring speed and cost | Each task now records its time and cloud cost | No before and after comparison was run |
| B10 | Guided Build removed from Workspace, with a pointer to Build with me | Its code remains for Learn & Code and Studio |
| W1, W9, W10, W12 | Already existed; the plan wording now says small things need no plan | Not reworked further |
| W2, W7, W11 | Task type and recipes moved into the options panel, slash commands, an offer to build big jobs step by step | |
| W3, W8 | Already existed (Shift+Tab access levels, undo per turn) | No new "rewind" command |
| W4, W6 | A change cannot be ticked done with nothing changed or run (refused once); one request to check changed files before finishing | |
| W5 | Already existed (questions with choices) | |
| W13, F2 | The project limit applies to every paid API run in the project | |
| S1, S2 | **Build it** in Studio turns the board into features in Build with me | |
| S3 | Autopilot's start buttons are replaced by Build it. A run already going keeps its panel | Parallel copies, screen check and dev-server check are **not** yet part of the shared builder |
| S4 | Already possible: choosing Gateway for a helper in Settings fills in the gateway | |
| C1–C8 | Crew builds a feature list with the Lead settling what it can, once per feature, using the builder's protections; a paused run's remaining work can be carried over | Crew's own runner and screens remain for its existing runs |
| L1–L3 | **Build and learn** from Learn & Code, **Explain this**, **I'll write this one** and **Check my work** | |
| Round 6 | Full automated test run, docs | No rehearsal in the installed app was run by Claude |
