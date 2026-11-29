# Build with me: the plan

Written 2026-11-29. Status: B1 done, B2 in first real use, and S0, R1, T1, P1, B4 and part of U1 built the same day and
covered by tests. None of those have been tried on real models yet. Section 6 says what each one does and what is left.

## 1. Goal

One way of working in KAI that feels like pairing with a strong coding assistant: you say what you want, it
understands, agrees a plan with you, builds it, checks it and shows you what changed. It should do most of its work on
your own hardware, use cloud models only when you allow it, and be able to run on its own once it has earned that.

KAI is shared with people who have no capable hardware of their own, so cloud and command-line models stay fully usable.

## 2. What goes wrong today

- Work is relayed between roles in separate chats. The Lead writes a task, the Builder works from a copy, and a
  shortened result goes back. Each hop loses information and costs a round trip.
- The role that plans cannot run commands, so it turns simple checks into written tasks.
- Local models are given long, broad tasks with long histories. They do well on one small change with one check.
- Five role names (Lead, Architect, Coach, Builder, Implementer) describe two jobs.
- There is no measure of which models can do which work, so trust in unattended runs is guesswork.

## 3. Principles

1. One conversation. Planning, building, checking and questions happen in the same place.
2. Two jobs: a **Planner** and a **Worker**.
3. KAI, not the model, decides that a task is done: the agreed check has to pass.
4. KAI runs commands and keeps their output. No model is asked to copy it from one place to another.
5. Ask before building. An open question always comes before a task.
6. Nothing paid happens without a setting that allows it, and KAI says when it switches model.
7. Measure before trusting.

## 4. How it works

### 4.1 Where the models run (one switch per conversation)

| Setting | Planner | Worker | Rescue after two failed tries |
|---|---|---|---|
| Gateway only (your own hardware) | own | own | none: the task is set aside with the reason |
| Gateway + cloud help (default when both are set up) | cloud | own | cloud, within a spending limit |
| Cloud only | cloud | cloud | the same or a stronger cloud model |

"Gateway only" never sends anything to a cloud provider. "Gateway" also covers a model server on this computer.

### 4.2 The flow

1. **Describe.** The Planner reads the project and asks its questions.
2. **Brief.** One page: what is wanted, what is not, how we will know it works. Saved in the project
   (`.kai/brief.md`) and read by every later run. It replaces long chat history as the memory of the work.
3. **Task list.** Small tasks, each naming the files it may change and one check. You approve the list once.
4. **Build.** The Worker does one task at a time, starting fresh with the brief, the task and the files it names.
5. **Check.** KAI runs the check. Pass: keep it, with a point to undo back to. Fail: retry once with a fresh start,
   then rescue or set aside.
6. **Report.** What changed, what passed, what needs you.

### 4.3 How much it does on its own

- **Watch me:** one step at a time, you approve each.
- **Ask between tasks:** it runs a task, shows the result, waits.
- **Run on your own:** it works the list and leaves a report. Offered once the benchmark gate (section 6) is met.
- Learning option on top: **I type, you check** (from Guided Build).

### 4.4 Rules that help a smaller model

- One change, a short file list and one check per task; split anything larger.
- Fresh context per task. No inherited looping or oversized history.
- Keep the coding model loaded; avoid swapping models between steps.
- Long command output is shortened from the middle so the result line survives.
- The loop breaker, repeat guard, edit feedback and failure hints stay on.

## 5. What already exists to build on

| Need | Existing piece |
|---|---|
| Planner plus Worker in one conversation | the Architect / Implementer split (`architect-loop.ts`) |
| Run until a check passes, with recovery | `auto-session.ts` |
| Approved list of small tasks | `task-queue.ts` |
| File limits per task | `taskScope` and `change-guard.ts` |
| Stuck and looping runs | `check-progress.ts`, `loop-breaker.ts`, the repeat guard |
| Replaying a task on any model | `evals.ts` |
| Undo points | the per-run checkpoints |

Not built yet: safety rules for builds, cloud rescue, review by a second model, undo per task, overnight runs and the
morning report.

## 6. Steps

### B1. Benchmark (measure first)

- A starter set of ten small, self-contained tasks that need no installed packages, each graded by a check the model
  cannot edit.
- Run the whole set on any model: own hardware, a cloud provider or a command-line agent.
- A scoreboard per model: passed out of ten, time and cost.
- Evaluation runs never wait for a person and stop after a time limit.
- Your own real tasks can be added with the existing "save an eval" form and scored the same way.

Done when: the set has been run on own hardware and on one cloud model, and both scores are written into section 7.

**Gate for unattended work:** 8 of 10 passed without help, on the model that will do the work.

### B2. One conversation

The "Build with me" screen: describe, questions, brief, task list, build, check, report. Built on Auto, the
Planner/Worker split and the task queue. The three-way switch. Lead, Crew and Guided Build move under "Advanced";
nothing is deleted.

Done when: a small feature can go from a sentence to a passing check without leaving the conversation, in each of the
three settings.

Built 2026-11-29, not yet tried with real models: the screen and its five steps, the three-way switch, the brief in
`.kai/brief.md`, task approval with a pace, the build through the task queue (which can now pause between tasks) and the
report. Not done: moving Lead, Crew and Guided Build under "Advanced". In B2 a rescue model is not called yet (B3), and
"Work down the list" can still stop to ask before a command (B4 covers unattended runs).

First real use (2026-11-29): questions, brief and tasks worked, and the first task passed on own hardware in under a
minute. The second looped because search skipped files over 256 KB. Fixed with: full access that applies to the running
task, an access choice and a changeable pace on the screen, no jumping to Workspace, a matching composer with progress,
and a read limit for the Planner. Seen and still open: a task's tests can be wrong, and its check can be one that passes
before the task is done.

Further first-use findings (2026-11-29), which set the order below:

- A task run **committed and pushed** to the project's main branch. The standing rules tell agents to commit and push,
  builds did not override them, and full access removed the question. A project that deploys from that branch may have
  published unreviewed work.
- When the same check kept failing, KAI only asked to continue or finish. Cloud help never stepped in, although the
  switch said "cloud help".
- A model wrote a test that expected the wrong thing, and passed work that did not allow something the brief called
  optional.
- The code map leaves out files over 200 KB.

### Order of the work, and where it stands

Built 2026-11-29. "Built" means in the code with automated tests, not yet proven on real work.

**S0. Safety (built)**

- A build never commits, pushes, deploys or publishes. Its runs are told so in the rules, and KAI refuses those commands
  during a build whatever the access setting, in its own tools, its terminal and outside tools that publish.
- Each build works on its own branch. The person merges. A project without Git, or in the middle of a merge, builds in
  its working files and says so.
- A command that destroys (deleting folders, wiping a database, ending programs) is asked about even with full access,
  and refused when the build runs on its own.
- If a commit appears during a task anyway, the build stops and says so.

- Everything a build starts (its commands, its checks and a command-line agent) runs with Git pushing to other
  computers switched off, which also covers a push made from inside a script.
- Changing or deleting a file that no saved copy holds, such as an ignored settings file, is asked about, or refused
  when nobody is there.
- With nobody there, outside tools that change things are not used.

Limits: KAI judges the command text. A script that deploys without Git, or a command that overwrites an ignored file,
is not stopped. Commands typed into KAI's terminal sessions are judged by their text only. A command-line agent as the
Worker cannot be stopped command by command. The report does not list commands that changed things outside the project.

**R1. Cloud rescue (built)**

| When | What happens |
|---|---|
| A task fails once (after Auto's own retries) | The cloud model reads the task, the changes and the failure, and gives the Worker a new approach |
| It still fails | The cloud model takes over that task, within the spending limit |
| That fails too | KAI explains, says what the cloud model thinks is wrong, and offers: try again with a changed check or note, skip it, or undo it |

- A try that goes round in circles is ended, so help can start: with cloud help ready, the same file changed six times
  or the same failure three times (ten and four without it), or repeated replies. If the check passes at that moment,
  the task counts as passed.
- Continuing or retrying a build uses the helpers chosen on the screen at that moment, and the screen says whether
  cloud help is on.
- The default limit for cloud help is $1 a build. On the screen any amount can be typed, or no limit chosen. Every step
  in shows its cost.
  Reviews may use up to half of it, so some is left for a task that gets stuck. A command-line agent that reports no
  cost is not held back by the limit.
- "Gateway only" never calls it.

**Why a model on your own hardware went round in circles (found 2026-11-29, fixed)**

A run took 222 steps and 34 minutes and was still stuck on one test. Mostly KAI gave it wrong or missing feedback:

- It was not told that commands run in Git Bash, and used Windows commands.
- Test commands piped into `tail` or `grep` reported success when tests failed, so repeated failures went unnoticed.
- An edit that replaced text with the same text reported success.
- A build task carried notes and memories from other work, filled its window, and forgot what it had tried.

Now the shell is said, a failure hidden by a pipe counts, an edit that changes nothing is refused, a build task on own
hardware starts with far shorter instructions, and the failing check and past changes survive when memory is
compressed. Still to test: whether sampling settings or passing the model's reasoning back reduces repetition.

**What the first real cloud build showed (2026-11-29, fixed)**

A model was started and a review paid for on a task that needed no change, and the screen showed nothing while the
review ran for about four minutes. Now a task with nothing changed is not reviewed; a task that only runs a test suite
is run by KAI, with a model only if it fails; checks, advice and reviews are shown with a timer, and a review can be
skipped; and cloud planning, tasks, reviews and advice are sent the same short context as a task on own hardware.
None of the build feature has yet been rehearsed end to end in the installed app.

**T1. Trust (built)**

- The code map includes files up to 4 MB, and every model has tools that find a definition and its uses.
- A task whose check already passes before any work is marked, and the Planner is told next time.
- A second model reviews the changes against the brief before a task counts as done. On "Gateway only" a fresh run of
  the same model reviews, which is weaker. What it finds gets the Worker one more try. Work that passes its check but
  still draws objections is kept and marked "Needs your look": accept it, have the problems fixed, or undo it.
- Undo per task puts the files back, and takes later tasks built on it with it. A copy is kept first, and "Bring back"
  restores the files that have not changed since. A project without Git keeps only its 20 newest copies, so an old task
  may no longer be undoable there.
- Approvals and questions appear inside Build with me.
- A model on your own hardware is offered outside tools through search, through a gateway as well as a local server.

Left: planning is guided to read less but has not been measured.

**P1. Proof (partly built)**

Ten harder tasks (several files, existing tests) are in the benchmark beside the starter set, and the unattended gate
(8 of 10) is judged on them. Left: run them on own hardware and cloud, and add tasks taken from real projects.

**B4. Unattended runs (built, untried)**

"Run on your own" never waits for a person. It will not run when no copy of the project can be saved (a large project
without Git), because nothing could be undone. A task that cannot pass is set aside and its changes are put back, with a
copy kept. Tasks on the same files wait with it, the rest carries on, and a morning report says what happened. Try 3
tasks watched, then 5 overnight, then one phase of a project.

Done when: five tasks run unattended with nothing left broken, committed or published.

What to expect overnight: a feature or one phase of a larger project, already agreed in the brief and split into tasks
with real checks. Not a large project from an idea to finished product in one night: decisions only the owner can make,
how screens look and feel, and anything without a check still need a person.

**U1. One way of working (partly built)**

Crew and Workflows moved under "Advanced"; nothing is deleted. Left: Planner and Worker replacing the other role names,
Guided Build's teaching features in the new screen, and removing screens that go unused.

**Later**

- Search over documents, decisions and past solutions (RAG).
- Compare other models on own hardware with the benchmark before switching.
- Training only if the harder tasks show a repeated weakness that tools and instructions do not fix. Approved tasks and
  corrections can be kept, with permission, as examples; check first that the training tools support the model.

### Enterprise work

KAI helps by keeping each build on its own branch, running the full tests before "done", reviewing changes to sign-in
and permissions for security, and leaving merges and releases to a person. It does not make a product enterprise grade
by itself.

### What the first rehearsal showed (2026-11-29)

A small build was run from start to finish in the installed app, on a throwaway project. Planning worked. The first
task showed these, now fixed:

- The Worker got the whole brief with its task, planned the whole feature, started on later tasks and marked steps done
  that it had been stopped from doing. It now gets a short background, then its task, then the files it may change.
- A test change the task had asked for stopped the build with "Press Resume", on a screen with no Resume button. An
  unattended build would have waited all night. The reviewer now judges test changes; with no review, the task shows
  "Needs your look".
- New questions and buttons appeared below the visible part of the page. The page now follows them.
- The Planner gave checks that already passed. It is now told to give such a task a new test file, and the reviewer is
  told when a check proved nothing.

The rest of the rehearsal, all five tasks passing, led to these:

- Commits. A build still never lets a model commit or push. KAI can now commit for the person, on the build's own
  branch only: each passed task automatically ("Auto commit"), or everything that passed with one button. It does not
  commit files that had uncommitted changes before the work, or files that usually hold keys, and it never pushes.
- A task's own check runs without asking. KAI already runs it itself.
- The cost of a stopped or skipped cloud call now counts against the limit.
- What a review and cloud help said on earlier tries is kept in the report.
- The reviewer and the helper are told they cannot run commands.
- A check that runs only existing test files is marked as weak on the task list.

## 7. Benchmark results

2026-11-29, starter set of ten tasks, run from Settings, Project automation, Model benchmark.

| Model | Passed | Total time | Per task | Cost |
|---|---|---|---|---|
| Own hardware, `gateway/coding` | 10 of 10 | 4 min 52 s | 19 to 38 s | $0.00 |
| DeepSeek, `deepseek-v4-pro` | 10 of 10 | 4 min 45 s | 21 to 46 s | $0.28 |

Both meet the gate. What this shows: given a small, clearly described task with a check, the model on our own hardware
did as well and as fast as the paid one, at no cost. What it does not show: how either does in a large existing
project, or when the task is vague. The starter set is too easy to tell them apart, so harder tasks taken from real
projects (several files, the project's own tests) are to be added before unattended runs are relied on.

## 8. Open decisions

- Whether the brief is committed with the project or kept private to each person.
- Whether KAI should offer to commit a finished build, after review, or leave all commits to the person.
- Whether $1 is the right default limit for cloud help.
- Which of Guided Build's teaching features move into the new screen first.
