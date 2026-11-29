# Build with me: the plan

Written 2026-11-29. Status: agreed. B1 is built and waiting to be run.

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
| Mac only (own hardware) | own | own | none: the task is set aside with the reason |
| Mac + cloud help (default when both are set up) | cloud | own | cloud, within a spending limit |
| Cloud only | cloud | cloud | the same or a stronger cloud model |

"Mac only" never sends anything to a cloud provider.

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

### B3. Rescue and undo

Cloud rescue after two failed tries, with the spending limit and a visible notice. An undo point per task: keep on
pass, return to it on failure. Committing stays your setting.

Done when: a task the Worker cannot do is either finished by the rescue model or undone and explained.

### B4. Unattended runs

Run the approved list overnight, set aside what fails and carry on with what does not depend on it, and write a morning
report. Offered only for a model that meets the gate.

Done when: a list of five tasks runs unattended with nothing left broken.

### After a few weeks of use

Remove the older screens that were not used.

## 7. Benchmark results

None yet. The benchmark is built: Settings, then project automation, then "Model benchmark".

## 8. Open decisions

- Whether the brief is committed with the project or kept private to each person.
- The default spending limit for rescue.
- Which of Guided Build's teaching features move into the new screen first.
