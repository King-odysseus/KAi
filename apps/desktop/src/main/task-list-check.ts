export interface CheckedTask {
  title: string;
  instructions: string;
  files: string[];
  check: string;
  onlyCheck?: boolean;
}

export interface TaskListConcern {
  title: string;
  reason: string;
}

const MAX_FILES = 3;
const MAX_INSTRUCTION_CHARS = 1_200;
const MIN_INSTRUCTION_CHARS = 40;
const MAX_TASKS = 12;
const MAX_SEPARATE_ASKS = 3;
const MAX_CONCERNS = 8;

/** Finds deterministic signs that a task list may be too hard for a small model. */
export function checkTaskList(tasks: readonly CheckedTask[]): TaskListConcern[] {
  const concerns: TaskListConcern[] = [];
  const add = (title: string, reason: string): void => { concerns.push({ title, reason }); };

  if (tasks.length > MAX_TASKS) add('Task list', `It has more than ${MAX_TASKS} tasks.`);
  const repeated = new Set<number>();
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i]!;
    if (!task.onlyCheck && task.files.length > MAX_FILES) add(task.title, `It names more than ${MAX_FILES} files to change.`);
    if (!task.onlyCheck && task.instructions.trim().length > MAX_INSTRUCTION_CHARS) add(task.title, `Its instructions are longer than ${MAX_INSTRUCTION_CHARS} characters; split the work or make the instruction more precise.`);
    if (!task.onlyCheck && !task.check.trim()) add(task.title, 'It has no check command.');
    if (task.instructions.trim().length < MIN_INSTRUCTION_CHARS) add(task.title, `Its instructions are shorter than ${MIN_INSTRUCTION_CHARS} characters.`);
    if (!task.files.length && !/\b[\w./-]+\.[a-z0-9]{1,8}\b/i.test(task.instructions)) add(task.title, 'Its instructions name no file and its file list is empty.');
    if (!task.onlyCheck && /^(?:npm\s+(?:test|run\s+(?:test|build))|pnpm\s+(?:test|run\s+(?:test|build))|yarn\s+(?:test|build))$/i.test(task.check.trim())) {
      add(task.title, 'It uses a whole-suite or build check instead of a targeted check.');
    }
    const asks = (task.instructions.match(/\band then\b|\balso\b|\b\d+\./gi) ?? []).length;
    if (asks > MAX_SEPARATE_ASKS) add(task.title, 'Its instructions contain several separate asks.');
    const signature = JSON.stringify([task.check.trim(), task.files]);
    if (tasks.slice(0, i).some((prior) => JSON.stringify([prior.check.trim(), prior.files]) === signature)) repeated.add(i);
  }
  for (const index of repeated) add(tasks[index]!.title, 'It repeats the same check command and file list as another task.');
  const priority = (reason: string): number => reason.startsWith('It has more than') ? 0
    : reason.includes('more than') ? 1
      : reason.includes('several separate asks') ? 2
        : reason.includes('no check') ? 3
          : reason.includes('whole-suite') ? 4
            : reason.includes('name no file') ? 5
              : reason.includes('longer than') ? 6
                : reason.includes('shorter than') ? 7 : 8;
  return concerns.map((concern, index) => ({ concern, index }))
    .sort((a, b) => priority(a.concern.reason) - priority(b.concern.reason) || a.index - b.index)
    .slice(0, MAX_CONCERNS).map(({ concern }) => concern);
}
