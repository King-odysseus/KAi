# Build with me: the plan

Written 2026-11-29. Status: agreed. B1 done (section 7). B2 built, waiting for its first real use.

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

Not built yet: the single flow and its screen, the project brief, the three-way switch, cloud rescue, undo per task,
overnight runs and the morning report.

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

### B3. Rescue and undo

Cloud rescue after two failed tries, with the spending limit and a visible notice. An undo point per task: keep on
pass, return to it on failure. Committing stays your setting.

Done when: a task the Worker cannot do is either finished by the rescue model or undone and explained.

### B4. Unattended runs

Run the approved list overnight, set aside what fails and carry on with what does not depend on it, and write a morning
report. Offered only for a model that meets the gate.

Done when: a list of five tasks runs unattended with nothing left broken.

What to expect overnight: a feature or one phase of a larger project, already agreed in the brief and split into tasks
with real checks. Not a large project from an idea to finished product in one night: decisions only the owner can make,
how screens look and feel, and anything without a check still need a person. A large project is a run of such nights,
each reviewed in the morning.

### After a few weeks of use

Remove the older screens that were not used.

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
- The default spending limit for rescue.
- Which of Guided Build's teaching features move into the new screen first.
