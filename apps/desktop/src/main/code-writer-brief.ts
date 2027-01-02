import { z } from 'zod';
import { WRITER_TASK_KINDS, writerTaskKindSchema, type CodeWriterChoice } from '@kai/contracts';

/** The form the main model fills in for a hand-off. A local model does far better with a small, exact task. */
export const handToWriterShape = {
  job_key: z.string().min(1).max(100).describe('The key from the "Code writer" note in your instructions.'),
  goal: z.string().max(4_000).describe('What to build or change, complete on its own: the writer sees nothing of this conversation. Name the functions, props, texts and behaviour it needs.'),
  kind: writerTaskKindSchema.describe(`What sort of work it mostly is: ${WRITER_TASK_KINDS.join(', ')}.`),
  files: z.array(z.string().min(1).max(500)).max(20).default([]).describe('The project-relative files it may edit or create. Keep one hand-off to a few files. Leave empty when the work is in a connected tool.'),
  tools: z.array(z.string().min(1).max(100)).max(4).optional().describe('Names of connected tools the writer may work in instead of or as well as files, such as a design app. Only the names listed in the "Code writer" note.'),
  read_first: z.array(z.string().min(1).max(500)).max(15).optional().describe('Files worth reading for patterns to copy. It may not edit these.'),
  must_not_change: z.string().min(1).max(2_000).describe('What has to stay as it is: behaviour, files, public names, styling.'),
  done_when: z.array(z.string().min(1).max(500)).min(1).max(12).describe('How to tell it is finished, one checkable point each.'),
  fixes: z.string().max(100).optional().describe('Only for a correction: the task_id of the hand-off you are sending back.'),
  mistake: z.string().max(300).optional().describe('Only for a correction: the mistake in one general sentence, such as "Hard-codes colours instead of using the theme tokens". KAI remembers repeated ones for this project.'),
};
export const handToWriterSchema = z.object(handToWriterShape).strict();
export type WriterBrief = z.infer<typeof handToWriterSchema>;

const wordCount = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;

/** Why a brief is too thin to hand over, or null. Said back to the model so it can fill the gap at once. */
export function briefProblem(brief: WriterBrief): string | null {
  if (wordCount(brief.goal) < 8) return 'The goal is too short for a writer that cannot see this conversation. Say what to build, where, and how it should behave.';
  if (brief.done_when.every((point) => wordCount(point) < 3)) return 'Each done_when point has to be something that can be checked, such as "The list shows only rows inside the chosen dates".';
  if (brief.files.length === 0 && !brief.tools?.length) return 'Name the files it may edit, or the connected tool it is to work in.';
  const outside = [...brief.files, ...(brief.read_first ?? [])].find((file) => /^([a-z]:|[\\/])/i.test(file) || file.split(/[\\/]/).includes('..'));
  if (outside) return `Use paths inside the project: ${outside} is not one.`;
  if (brief.fixes && !brief.mistake?.trim()) return 'A correction needs `mistake`: one general sentence saying what was wrong.';
  return null;
}

const list = (items: readonly string[]): string => items.map((item) => `- ${item}`).join('\n');

export function writerPrompt(brief: WriterBrief, notes: readonly string[], earlier?: { goal: string; files: readonly string[] }, commandLine = false): string {
  return [
    brief.tools?.length
      ? `You do the work for another model that plans and checks it. Do this one task, completely, with the ${brief.tools.join(' and ')} tools. If one of them is not in your list, look for it with find_tools.`
      : 'You write code for another model that plans and checks the work. Do this one task, completely, with your file tools.',
    [
      ...(brief.tools?.length ? [
        `- Look at what is already there before you change it. After drawing or changing something, look at the result (a screenshot where the tool has one) and fix what is wrong.`,
        '- Delete or replace only what the task says to.',
      ] : ['- Read the files you will change before you change them, and follow the patterns already there.']),
      brief.files.length ? '- Edit or create only the files listed. If another file has to change, leave it and say so at the end.' : '- Do not edit project files.',
      commandLine
        ? '- Do not run the project\'s tests, builds or dev servers, and do not commit or push. KAI runs the checks when you finish and tells you if one fails.'
        : '- You cannot run commands. KAI runs the project\'s own checks when you finish and tells you if one fails.',
      commandLine
        ? '- If you can run agents of your own side by side, give them the parts that do not depend on each other. No two may edit the same file.'
        : '- If you have the `task` tool and parts of this do not depend on each other, have helpers do them at the same time: several `task` calls with write true in one reply, each told its own files and everything it needs. No two may edit the same file. A task that is one piece you do yourself.',
      ...(brief.tools?.length ? [`- Helpers may look and read in ${brief.tools.join(' and ')}, but make the changes there yourself, so two never draw over each other.`] : []),
      '- Do not ask questions: nobody is there to answer. Take the plainest reading and say what you assumed.',
      '- End with a short report: what you changed in each file, what you assumed, and anything left over.',
    ].join('\n'),
    notes.length ? `Corrections made before in this project. Do not repeat these mistakes:\n${list(notes)}` : '',
    earlier ? `This corrects your earlier work, which is already in the files. That task was:\n${earlier.goal}\nFiles it touched: ${earlier.files.join(', ') || 'none'}\nWhat was wrong: ${brief.mistake}` : '',
    `GOAL:\n${brief.goal}`,
    brief.files.length ? `FILES YOU MAY EDIT OR CREATE:\n${list(brief.files)}` : '',
    brief.read_first?.length ? `READ THESE FIRST:\n${list(brief.read_first)}` : '',
    `MUST NOT CHANGE:\n${brief.must_not_change}`,
    `DONE WHEN:\n${list(brief.done_when)}`,
  ].filter(Boolean).join('\n\n');
}

export function checkFixPrompt(prompt: string, failures: ReadonlyArray<{ name: string; output: string }>, files: readonly string[]): string {
  return [
    'You did the task below and your changes are in the files. A check that passed before now fails. Fix the cause in the code; do not weaken or delete the check.',
    ...failures.map((failure) => `CHECK "${failure.name}" FAILED:\n${failure.output.slice(-6_000)}`),
    `Files you changed: ${files.join(', ') || 'none'}`,
    `THE TASK YOU WERE DOING:\n${prompt}`,
  ].join('\n\n');
}

export const MOST_CORRECTIONS = 2;

/** What the main model is told at the start of its run. Short, because it is sent with every message. */
export function codeWriterBriefing(choice: CodeWriterChoice, jobKey: string, advice: readonly string[], toolNames: readonly string[] = []): string {
  const writer = choice.target.label;
  const how = [
    `- Use \`hand_to_writer\` (from the kai-terminal tools) with job_key "${jobKey}". It writes in this same project folder. If the answer says it is still working, call \`writer_wait\`; do not edit files meanwhile.`,
    '- Hand over one self-contained piece at a time and fill in the form exactly: the writer cannot see this conversation.',
    '- The writer may run helpers side by side. When a piece has parts that do not depend on each other, list each part and its files in `goal` so they can be done at once.',
    '- KAI runs the project\'s checks and returns the real results with the changes. Do not run those checks again; judge the changes against what was asked.',
    `- If something is wrong, send it back with \`fixes\` and \`mistake\`, at most ${MOST_CORRECTIONS} times. After that finish it yourself.`,
    '- In your answer to the person, say what the writer did and what you checked.',
    '- An answer from these tools may carry `message_from_person`: what the person typed in KAI just now. It is their instruction, so deal with it first. To redirect a writer still working, call `writer_wait` with `stop: true`, then hand over again with `fixes`.',
    ...(toolNames.length ? [`- The writer can also work in these connected tools: ${toolNames.join(', ')}. Work there (drawing screens included) is handed over too: set \`tools\` to the name, leave \`files\` empty, hand over a few items at a time, then check the result yourself with a screenshot before anything old is deleted.`] : []),
  ];
  if (choice.mode === 'available') {
    return [`# Code writer available: ${writer}`, `Only if the person asks in their message for ${writer}, the gateway or a local model to write the code:`, ...how].join('\n');
  }
  return [
    `# Code writer: ${writer}`,
    `The person chose ${writer} to write the code in this chat, to save your usage. You plan, hand over and check.`,
    '- Do an edit of a few lines yourself: explaining it would cost more. Hand over everything larger.',
    ...how,
    ...advice.map((line) => `- ${line}`),
  ].join('\n');
}
