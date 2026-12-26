import { execFile, spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { aftercare, editedPaths, withAftercare } from './edit-aftercare';
import { contentHash, ReadLedger, repeatedReadNote } from './read-ledger';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import { z } from 'zod';
import { diffHunks, planItemStateSchema, policyDenies, type AppSettings, type AutonomyMode, type PermissionKey, type PermissionRule } from '@kai/contracts';
import type { ToolHookRunner } from './automation';
import { FileConflictError, readProjectFile, writeProjectFile } from './project-files';
import { RunGuard } from './run-guard';
import { readPlan, writePlan } from './plan-store';
import { isParallelCopy } from './parallel-session';
import { BACKGROUND_REFUSAL, launchesBackgroundProcess } from './process-cleanup';
import { isDevServerCommand, listProjectServers, secondServerRefusal, serversServing, startFolder, stopProjectServer } from './project-servers';
import { findGitBash } from './terminal';
import { runTypeDiagnostics } from './type-diagnostics';
import { GATEWAY_TOOLS, GATEWAY_TOOL_DEFINITIONS, type GatewayClient } from './gateway-tools';
import { WEB_TOOLS, WebToolRuntime, webFetchToolInputSchema, webSearchToolInputSchema, webToolDefinitionsFor } from './web-tools';
import { outlineFile } from './repo-map';
import { closestRegion, matchLines, parseNotice } from './edit-feedback';
import { findDefinitions, findUsages } from './code-symbols';
import { hidesFailure } from './check-progress';
import { buildGuard } from './build-guard';
import { pushBlockEnv } from './build-safety';
import { argumentHint, MAX_COMMAND_TIMEOUT_MS, repairToolArguments } from './tool-call-repair';
import { matchEdit } from './edit-match';
import { parseApplyPatch } from './apply-patch';
import { planStateWord } from './plan-state';
import { promisify } from 'node:util';

const MAX_READ_BYTES = 512 * 1024;
const MAX_READ_LINES = 400;
/**
 * What a read with no range returns on the person's own model: every token read costs it time (about a second per thousand
 * on the gateway), and whole files were most of a job's growth. It can still ask for any part, up to MAX_READ_LINES.
 */
export const OWN_MODEL_DEFAULT_READ_LINES = 120;
/** A single very long line (minified code, a data file) is cut here on the person's own model. */
const OWN_MODEL_LINE_CHARS = 400;
/** About a hundred lines: past this, writing a file out whole is worth a word. */
const LARGE_FILE_CHARS = 4_000;
/** How many files one listing looks at, and how many one search opens. Reaching either is said in the result. */
const MAX_LIST_WALK_FILES = 30_000;
const MAX_SEARCH_FILES = 8_000;
/** Folders walked after everything else, so that if a limit is reached it is these that are left out. */
const LATE_DIRECTORY = /^\.|^(?:tmp|temp)(?:[-_.]|$)/i;
const MAX_SEARCH_RESULTS = 50;
const MAX_LIST_RESULTS = 500;
const MAX_WRITE_TEXT = 400_000;
const MAX_MULTI_EDITS = 40;
/** Source files get large. A search that quietly skipped one told the model something did not exist when it did. */
const MAX_SEARCH_FILE_BYTES = 4 * 1024 * 1024;
const MAX_EDIT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_EDIT_TEXT = 100_000;
const execFileAsync = promisify(execFile);
const MAX_REVIEW_DIFF_CHARS = 30_000;
const MAX_COMMAND_LENGTH = 20_000;
const MAX_COMMAND_OUTPUT = 200_000;
const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
/** How long to keep reading a finished command's output before giving up on pipes a background process still holds. */
const OUTPUT_DRAIN_GRACE_MS = 400;
const IGNORED_DIRECTORIES = new Set([
  '.git',
  '.hg',
  '.svn',
  '.next',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'out',
  'release',
]);

/** Argument names a model sends in the other style, against the ones the tools declare. */
const ARGUMENT_ALIASES: ReadonlyArray<readonly [string, string]> = [
  ['startLine', 'start_line'],
  ['endLine', 'end_line'],
  ['oldText', 'old_text'],
  ['newText', 'new_text'],
  ['replaceAll', 'replace_all'],
  ['maxResults', 'max_results'],
  ['timeoutMs', 'timeout_ms'],
  ['maxChars', 'max_chars'],
];
const LINE_ARGUMENTS = new Set(['start_line', 'end_line']);
/** The built-in tools whose arguments may be put right. An outside server's tool keeps the names it was sent. */
const REPAIRABLE_TOOLS = new Set(['read_file', 'search_files', 'list_files', 'replace_in_file', 'multi_edit', 'write_file', 'create_file', 'run_command', 'web_fetch']);

/** A built-in tool's arguments as KAI judges and runs them. */
export function preparedArguments(name: string, input: unknown): unknown {
  return REPAIRABLE_TOOLS.has(name) ? repairToolArguments(name, withDeclaredNames(input)) : input;
}

/**
 * read_file answers with `startLine` and `endLine`, so a model asks with them, and was refused: in one run eight times
 * running for the same file. The declared name wins when both are given, and a line number sent as text is a number.
 */
export function withDeclaredNames(input: unknown): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const record: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  for (const [alias, declared] of ARGUMENT_ALIASES) {
    if (!(alias in record)) continue;
    if (!(declared in record)) record[declared] = record[alias];
    delete record[alias];
  }
  for (const key of LINE_ARGUMENTS) {
    const value = record[key];
    if (typeof value === 'string' && /^\s*\d+\s*$/.test(value)) record[key] = Number(value);
  }
  if (Array.isArray(record.edits)) record.edits = record.edits.map(withDeclaredNames);
  return record;
}

const outlineInputSchema = z.object({ path: z.string().min(1) }).strict();

const readFileInputSchema = z
  .object({
    path: z.string().min(1).max(1_024),
    start_line: z.number().int().min(1).optional(),
    end_line: z.number().int().min(1).optional(),
  })
  .strict();

const searchFilesInputSchema = z
  .object({
    query: z.string().min(1).max(200),
    path: z.string().min(1).max(1_024).optional(),
    max_results: z.number().int().min(1).max(MAX_SEARCH_RESULTS).optional(),
    regex: z.boolean().optional(),
    glob: z.string().min(1).max(200).optional(),
  })
  .strict();

const findSymbolInputSchema = z
  .object({
    name: z.string().min(1).max(200),
    path: z.string().min(1).max(1_024).optional(),
  })
  .strict();

const listFilesInputSchema = z
  .object({
    pattern: z.string().min(1).max(200).optional(),
    path: z.string().min(1).max(1_024).optional(),
    max_results: z.number().int().min(1).max(MAX_LIST_RESULTS).optional(),
  })
  .strict();

const writeFileInputSchema = z
  .object({
    path: z.string().min(1).max(1_024),
    content: z.string().max(MAX_WRITE_TEXT),
  })
  .strict();

const applyPatchInputSchema = z.object({ patch: z.string().min(1) }).strict();

const multiEditInputSchema = z
  .object({
    path: z.string().min(1).max(1_024),
    edits: z
      .array(
        z
          .object({
            old_text: z.string().min(1).max(MAX_EDIT_TEXT),
            new_text: z.string().max(MAX_EDIT_TEXT),
            replace_all: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_MULTI_EDITS),
  })
  .strict();

const deleteFileInputSchema = z.object({ path: z.string().min(1).max(1_024) }).strict();

const moveFileInputSchema = z
  .object({
    from: z.string().min(1).max(1_024),
    to: z.string().min(1).max(1_024),
  })
  .strict();

const replaceInFileInputSchema = z
  .object({
    path: z.string().min(1).max(1_024),
    old_text: z.string().min(1).max(MAX_EDIT_TEXT),
    new_text: z.string().max(MAX_EDIT_TEXT),
    replace_all: z.boolean().optional(),
  })
  .strict();

const createFileInputSchema = z
  .object({
    path: z.string().min(1).max(1_024),
    content: z.string().max(MAX_EDIT_TEXT),
  })
  .strict();

const updatePlanInputSchema = z
  .object({
    items: z.array(z.object({ text: z.string().trim().min(1).max(300), state: z.preprocess(planStateWord, planItemStateSchema) }).strict()).max(50),
  })
  .strict();

/** The other words models use for the three plan states, so a plan is not refused and sent again over one of them. */
const diagnosticsInputSchema = z.object({ path: z.string().trim().min(1).max(1_024).optional() }).strict();
const relatedTestsInputSchema = z.object({ path: z.string().trim().min(1).max(1_024) }).strict();
const writePreviewInputSchema = z.object({ path: z.string().trim().min(1).max(1_024), content: z.string().max(MAX_WRITE_TEXT) }).strict();
const applyPreviewInputSchema = z.object({ path: z.string().trim().min(1).max(1_024), preview_id: z.string().uuid() }).strict();

const stopProjectServerInputSchema = z
  .object({ pid: z.number().int().positive().optional(), port: z.number().int().min(1).max(65_535).optional() })
  .strict();

const runCommandInputSchema = z
  .object({
    command: z.string().trim().min(1).max(MAX_COMMAND_LENGTH),
    cwd: z.string().min(1).max(1_024).optional(),
    timeout_ms: z.number().int().min(100).max(MAX_COMMAND_TIMEOUT_MS).optional(),
  })
  .strict();

export const askUserInputSchema = z
  .object({
    question: z.string().trim().min(1).max(1_000),
    context: z.string().trim().min(1).max(2_000).optional(),
    options: z.array(z.string().trim().min(1).max(200)).min(2).max(4),
    // When true, a person may answer with their own words instead of one of the options.
    allow_free_text: z.boolean().optional(),
  })
  .strict();

export const exploreInputSchema = z
  .object({
    question: z.string().trim().min(1).max(1_000),
  })
  .strict();

export const taskInputSchema = z
  .object({
    prompt: z.string().trim().min(1).max(8_000),
    /** Optional model for the helper. Blank uses the parent run's model. */
    model: z.string().trim().min(1).max(100).optional(),
    /** True for a helper that edits files. Several in one round each work in their own copy of the project. */
    write: z.boolean().optional(),
  })
  .strict();

export const projectToolDefinitions = [
  {
    type: 'function',
    name: 'update_plan',
    description: 'Record or revise your plan for the current task: a short list of steps and which are done. Call this first for anything that takes more than a couple of steps, and again whenever a step finishes or the plan changes. It is what tells KAI whether the task is finished, so keep it current rather than describing the plan in your reply.',
    parameters: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          maxItems: 50,
          description: 'The whole plan, in order. Replace the list rather than appending to it.',
          items: {
            type: 'object',
            properties: {
              text: { type: 'string', description: 'One step, short enough to read at a glance.' },
              state: { type: 'string', enum: ['pending', 'active', 'done'], description: 'How far this step has got.' },
            },
            required: ['text', 'state'],
            additionalProperties: false,
          },
        },
      },
      required: ['items'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'view_image',
    description: 'View a local PNG, JPEG, GIF or WebP image inside the active project. Use this to inspect pictures and saved screenshots directly.',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'Project-relative image path.' } }, required: ['path'], additionalProperties: false },
  },
  {
    type: 'function',
    name: 'read_file',
    description: 'Read a UTF-8 text file inside the active project. Paths are relative to the project root.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Project-relative file path.' },
        start_line: { type: 'integer', minimum: 1, description: 'Optional first line to return (1-based).' },
        end_line: { type: 'integer', minimum: 1, description: 'Optional last line to return (1-based).' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'outline_file',
    description: 'List what a source file declares (functions, classes, constants, types, exports), each with its line number. One call shows a file\'s shape; then read_file the lines you need.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Project-relative path of the file.' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'search_files',
    description: 'Search text files inside the active project for a case-insensitive string, or a regular expression when regex is true.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Text to search for, or a JavaScript regular expression when regex is true.' },
        path: { type: 'string', description: 'Optional project-relative file or directory to search.' },
        regex: { type: 'boolean', description: 'Treat query as a regular expression.' },
        glob: { type: 'string', description: 'Only search files whose project-relative path matches this glob, for example "src/**/*.ts".' },
        max_results: { type: 'integer', minimum: 1, maximum: MAX_SEARCH_RESULTS },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'find_definition',
    description: 'Find where a function, class, type or variable is defined, by its exact name. Use this instead of searching text when you know the name.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The exact name, for example "createUser".' },
        path: { type: 'string', description: 'Optional project-relative file or directory to look in.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'find_usages',
    description: 'Find every line that uses a name, across the project, large files included. Use this before changing something that other code depends on.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The exact name, for example "createUser".' },
        path: { type: 'string', description: 'Optional project-relative file or directory to look in.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'replace_in_file',
    description: 'Replace exact text in an existing project file. Use this for code changes instead of rewriting a whole file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Project-relative file path.' },
        old_text: { type: 'string', description: 'Exact existing text to replace.' },
        new_text: { type: 'string', description: 'Replacement text.' },
        replace_all: { type: 'boolean', description: 'Replace every exact occurrence when true; otherwise require one occurrence.' },
      },
      required: ['path', 'old_text', 'new_text'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'create_file',
    description: 'Create a new UTF-8 text file inside the active project. Existing files are never overwritten.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Project-relative path for the new file.' },
        content: { type: 'string', description: 'Initial file content.' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'list_files',
    description: 'List project files, optionally only those matching a glob such as "src/**/*.ts". Skips node_modules, build output and .git.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Glob matched against project-relative paths. Omit to list everything.' },
        path: { type: 'string', description: 'Optional project-relative directory to list under.' },
        max_results: { type: 'integer', minimum: 1, maximum: MAX_LIST_RESULTS },
      },
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'multi_edit',
    description: 'Apply several exact-text replacements to one file in order. All of them apply or none do, so use it for a change that needs more than one edit.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Project-relative file path.' },
        edits: {
          type: 'array',
          description: 'Replacements applied in order; each sees the result of the previous one.',
          items: {
            type: 'object',
            properties: {
              old_text: { type: 'string' },
              new_text: { type: 'string' },
              replace_all: { type: 'boolean' },
            },
            required: ['old_text', 'new_text'],
            additionalProperties: false,
          },
        },
      },
      required: ['path', 'edits'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'apply_patch',
    description: 'Apply a Codex-style patch that can update, create or delete files in one atomic call.',
    parameters: {
      type: 'object',
      properties: {
        patch: { type: 'string', description: 'The full Codex V4A envelope, from *** Begin Patch to *** End Patch.' },
      },
      required: ['patch'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'write_file',
    description: 'Write the full content of a project file, creating it or replacing it. Prefer replace_in_file or multi_edit for small changes to a large file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Project-relative file path.' },
        content: { type: 'string', description: 'The complete new file content.' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'preview_file_edit',
    description: 'Prepare a complete replacement for an existing project text file without writing it. Returns a diff and preview ID. Call apply_previewed_edit only after reviewing the diff; the apply step checks that the file has not changed since preview.',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'Project-relative path.' }, content: { type: 'string', description: 'The full proposed file content.' } }, required: ['path', 'content'], additionalProperties: false },
  },
  {
    type: 'function',
    name: 'apply_previewed_edit',
    description: 'Apply a previously reviewed preview_file_edit result. The path and preview ID must match, and the file must still have the exact contents it had at preview time.',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'The same project-relative path used in preview_file_edit.' }, preview_id: { type: 'string', description: 'The preview ID returned by preview_file_edit.' } }, required: ['path', 'preview_id'], additionalProperties: false },
  },
  {
    type: 'function',
    name: 'move_file',
    description: 'Move or rename a project file. The destination must not exist.',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Existing project-relative path.' },
        to: { type: 'string', description: 'New project-relative path.' },
      },
      required: ['from', 'to'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'delete_file',
    description: 'Delete one project file. Directories are never deleted.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Project-relative file path.' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'ask_user',
    description: 'Ask the user a question with a short list of answers when the task genuinely cannot proceed without their decision. The question appears in the conversation, so explain the relevant findings and trade-offs in context. Make each option understandable without relying on unexplained item numbers. Use this instead of ending your turn with a question in your reply.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'A self-contained question, short enough to read at a glance.' },
        context: { type: 'string', description: 'Why this decision is needed now, what was found, and what each choice changes. Explain any item numbers or project-specific names used in the question or options.' },
        options: {
          type: 'array',
          minItems: 2,
          maxItems: 4,
          description: 'Two to four short, mutually exclusive answers the user can pick from.',
          items: { type: 'string' },
        },
        allow_free_text: { type: 'boolean', description: 'Set true if a typed answer is also acceptable, not only one of the options.' },
      },
      required: ['question', 'options'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'explore',
    description: 'Hand a question off to a read-only helper that searches and reads files to answer it, then reports back a short answer. Use this for a broad "where/how does X work" question instead of reading many files yourself — the helper\'s intermediate reads do not fill up your own context, only its answer does. The helper cannot edit files, run commands, or ask further questions; give it a question it can answer by reading.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'What to find out, specific enough for the helper to search for.' },
      },
      required: ['question'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'task',
    description: 'Hand a self-contained side task to a helper agent with its own context. By default the helper is read-only: it reads and searches the project (and the web if enabled) and returns only its final answer. Set write to true for a helper that writes code: it can create and edit files, but still cannot run commands, ask questions, or start its own helpers. Call task several times in one turn and the helpers run at the same time; writing helpers each work in their own copy of the project, which is checked and merged back for you, and the result lists the files each one changed. Use helpers when a job has separate parts that do not touch the same files (a page, its tests and its styles; two unrelated modules), or to keep a lot of reading out of your own context. Do not use them for a small job, and never give two writing helpers the same file. Give each one everything it needs: it cannot see this conversation.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'The task, with everything the helper needs to work on its own, including which files it owns.' },
        model: { type: 'string', description: 'Optional model for the helper. Leave out to use the same model as this run.' },
        write: { type: 'boolean', description: 'True if the helper should write or edit files. Needs Auto-edit or Full access. Leave out for a read-only helper.' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'diagnostics',
    description: 'Read the project\'s current errors straight from its checker (TypeScript, or ruff/mypy for Python, cargo check for Rust, go vet for Go), as file, line, column, code and message. Cheaper and more exact than running a build and reading its output. Pass path to look at one file or folder. Run it after editing code to confirm you broke nothing.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Optional project-relative file or folder to report on. Omit for the whole project.' } },
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'list_project_checks',
    description: 'Discover checks declared by the project (package scripts, Python, Go, Rust, or Make). Returns available commands without running them. Use this before choosing a check; running commands still follows the current permission rules.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    type: 'function',
    name: 'find_related_tests',
    description: 'Find likely test files for a source file by matching its filename and common test naming conventions. Read-only; it reports candidates and does not claim they cover the implementation.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Project-relative source file.' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'review_task_changes',
    description: 'Review the current Git diff before finishing. Returns changed paths and a bounded diff against HEAD, without changing Git state. Untracked files are listed separately and are not included in the diff.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    type: 'function',
    name: 'project_servers',
    description: 'List the dev servers running from inside this project (pid, ports, folder). Check this before starting a dev server: reuse a running one instead of starting a second in the same folder.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    type: 'function',
    name: 'stop_project_server',
    description: 'Stop one of this project\'s own dev servers (a program listening on a port and running from inside the project folder), by pid or port, for example a stale or broken server. Nothing outside the project can be stopped with it. Start a fresh server afterwards with the project\'s dev command.',
    parameters: {
      type: 'object',
      properties: {
        pid: { type: 'integer', description: 'The server\'s process id, from project_servers.' },
        port: { type: 'integer', description: 'A port the server listens on.' },
      },
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'run_command',
    description: 'Run a shell command in the active project. Commands use your user permissions and may access resources outside the project, so approval is required outside Full mode.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to run.' },
        cwd: { type: 'string', description: 'Optional working directory relative to the project root.' },
        timeout_ms: {
          type: 'integer',
          minimum: 100,
          maximum: MAX_COMMAND_TIMEOUT_MS,
          description: 'Optional timeout in milliseconds. Defaults to 30000 and cannot exceed 600000 (ten minutes).',
        },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
] as const;

export type ProjectToolName = (typeof projectToolDefinitions)[number]['name'];

export interface ProjectToolExecution {
  ok: boolean;
  output: unknown;
  changedFile?: {
    path: string;
    action: 'edited' | 'created';
    summary: string;
    /** Unified diff of before/after, so the activity card can show the comparison. */
    diff?: string;
  };
}

/** A unified diff for the activity card, built from the before/after text the tool already has in hand. */
function unifiedDiff(filePath: string, before: string, after: string): string {
  const hunks = diffHunks(before, after);
  if (hunks.length === 0) return '';
  const clean = (line: string): string => line.replace(/\r?\n$/, '');
  const lines = [`--- a/${filePath}`, `+++ b/${filePath}`];
  for (const hunk of hunks) {
    lines.push(`@@ -${hunk.oldStart},${hunk.removed.length} +${hunk.newStart},${hunk.added.length} @@`);
    lines.push(...hunk.contextBefore.map((line) => ` ${clean(line)}`));
    lines.push(...hunk.removed.map((line) => `-${clean(line)}`));
    lines.push(...hunk.added.map((line) => `+${clean(line)}`));
    lines.push(...hunk.contextAfter.map((line) => ` ${clean(line)}`));
  }
  return lines.join('\n');
}

// An ask carrying `rule` is the id of the user's own project rule that asked about the call. It is sticky: no later
// step may relax it into an allow, and an unattended decider must refuse it rather than answer for the person.
export type ProjectToolPolicy =
  | { decision: 'allow' }
  | { decision: 'ask'; title: string; detail: string; risk: 'low' | 'medium' | 'high'; rule?: string }
  | { decision: 'deny'; reason: string };

export interface ExternalToolPort {
  definitions(): Promise<readonly unknown[]>;
  policy(name: string, autonomy: AutonomyMode): ProjectToolPolicy | undefined;
  execute(name: string, input: unknown, signal?: AbortSignal): Promise<ProjectToolExecution | undefined>;
}

// Commands that send work off this machine or change a shared service. They always need a human decision.
const PUBLISHING_COMMAND = /\b(?:git\s+(?:(?:-[Cc]\s+\S+|-{1,2}[\w-]+(?:=\S+)?)\s+)*push|gh\s+(?:pr\s+(?:create|merge|close|ready)|repo\s+(?:create|delete|edit)|release\s+(?:create|delete)|workflow\s+run)|npm\s+publish|pnpm\s+publish|yarn\s+publish|cargo\s+publish|docker\s+push)\b/i;

export function isPublishingCommand(command: string): boolean {
  return PUBLISHING_COMMAND.test(command);
}

/** A plan step that begins like this says something will be changed. */
const CHANGE_STEP = /^\s*(?:add|update|create|fix|implement|write|change|remove|delete|refactor|edit|rename|parse|store|wire|move|replace)\b/i;

const PREFERRED_EDIT_NOTE = 'Use this tool for code changes: it is the edit tool that works best for this model.';

/**
 * Puts the preferred edit tool ahead of the other one and says it is the one to use. Neither is removed, and the rest
 * of the list keeps its order, so the list is the same on every turn of a run.
 */
export function orderEditTools(definitions: readonly unknown[], style: 'replace' | 'patch' | undefined): readonly unknown[] {
  if (!style) return definitions;
  const nameOf = (definition: unknown) => (definition as { name?: string } | null)?.name;
  const preferred = style === 'patch' ? 'apply_patch' : 'replace_in_file';
  const other = style === 'patch' ? 'replace_in_file' : 'apply_patch';
  const preferredAt = definitions.findIndex((definition) => nameOf(definition) === preferred);
  const otherAt = definitions.findIndex((definition) => nameOf(definition) === other);
  if (preferredAt < 0) return definitions;
  const marked = { ...(definitions[preferredAt] as object), description: `${(definitions[preferredAt] as { description?: string }).description ?? ''} ${PREFERRED_EDIT_NOTE}`.trim() };
  const result = [...definitions];
  if (otherAt >= 0 && otherAt < preferredAt) {
    result.splice(preferredAt, 1);
    result.splice(otherAt, 0, marked);
  } else {
    result[preferredAt] = marked;
  }
  return result;
}

const EDIT_TOOLS = new Set(['replace_in_file', 'apply_patch', 'create_file', 'multi_edit', 'write_file', 'move_file', 'delete_file', 'apply_previewed_edit']);

/** A file a text reader has no business opening, and which the refusal should name as such. */
const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp|bmp|ico|avif|tiff?)$/i;

/**
 * What a model needs to fix a call with bad arguments. The raw validation dump is meant for programmers: a model that
 * sent no arguments at all reads it as noise and repeats the same call.
 */
export function describeArgumentError(name: string, rawInput: unknown, error: z.ZodError): string {
  const problems = error.issues.map((issue) => {
    const field = issue.path.join('.') || 'arguments';
    return issue.code === 'invalid_type' && issue.received === 'undefined'
      ? `"${field}" is required (${issue.expected})`
      : `"${field}": ${issue.message}`;
  });
  const sent = rawInput === undefined || rawInput === null || (typeof rawInput === 'object' && Object.keys(rawInput as object).length === 0)
    ? 'You sent no arguments.'
    : `You sent: ${JSON.stringify(rawInput).slice(0, 300)}`;
  return `The ${name} call was not run because its arguments are invalid: ${problems.join('; ')}. ${sent} Call ${name} again and fill in every required argument.`;
}

export class DesktopProjectToolRuntime {
  /** The characters one result may take in the model's history, set for a model on the person's own hardware. */
  outputLimit: number | undefined;
  private resolvedRoot: Promise<string> | undefined;
  /** Per-run limits: a spend ceiling and repeated-call detection. */
  readonly guard = new RunGuard();
  /** User-owned rules and tool hooks loaded for this project when the run started. */
  permissionRules: readonly PermissionRule[] = [];
  toolHook: ToolHookRunner | undefined;
  /** A nested helper gets only these tools. Undefined means every built-in tool. */
  toolFilter: ReadonlySet<string> | undefined;
  /** The conversation this run belongs to: the plan it keeps is that conversation's own, never the project's. */
  conversationId: string | undefined;
  /** Set for a model with very little room, which is then offered fewer tools. */
  smallWindow = false;
  /** The edit style this model does best with (Y7): its tool is listed first and named as the one to use. Both stay offered. */
  preferredEditStyle: 'replace' | 'patch' | undefined;
  /** What this run has read, so an unchanged repeat gets a note instead of the same text (Y5). */
  readonly reads = new ReadLedger();
  /** Run the project's formatter on a file after an edit (O5). Set by the run from Settings; off for helpers and tests. */
  formatAfterEdit = false;
  /**
   * References the model may read but not change (O6): a path that starts with @name/ is read inside that folder
   * instead of the project. Writes never reach them; resolveInsideProject refuses such a path.
   */
  referenceRoots: ReadonlyArray<{ name: string; root: string }> = [];
  /** Check an edited file for errors and report them with the edit (Y8). Set by the run from Settings. */
  checkAfterEdit = false;
  /** The person's deny-only policies (O8). Checked before every other rule; a denied tool is never offered either. */
  policies: AppSettings['policies'] = { deny: [] };
  /** A check after an edit took too long once in this run, so it is not tried again. */
  private checkTooSlow = false;
  /** Set on a run on the person's own gateway: the gateway runs web search, page reading and project search, in place of the web tools below. */
  gateway: GatewayClient | undefined;
  private readonly largeWriteCounts = new Map<string, number>();
  private readonly failedEdits = new Map<string, { hash: string; oldText: string }>();
  private readonly editPreviews = new Map<string, { path: string; hash: string; content: string; eol: 'lf' | 'crlf'; bom: boolean; diff: string }>();

  constructor(
    private readonly root: string,
    private readonly customPermissions: Partial<Record<PermissionKey, boolean>> = {},
    /** Present when this run may use the web tools. Absent for nested helpers and older call sites. */
    private readonly web?: WebToolRuntime,
  ) {}

  /** An edit or shell command was refused for plan mode in this run. */
  private refusedForPlanMode = false;
  /** An edit tool has succeeded in this run. */
  private editsMade = 0;
  /** Files were changed and nothing has been run since to check them. */
  private uncheckedEdits = false;
  private checkAsked = false;
  /** How many changes and commands there were when the plan was last recorded, and whether a tick was refused. */
  private editsAtPlan: number | null = null;
  private tickRefused = false;

  setPolicy(policy: { permissionRules?: readonly PermissionRule[]; toolHook?: ToolHookRunner }): void {
    this.permissionRules = policy.permissionRules ?? [];
    this.toolHook = policy.toolHook;
  }

  get rootPath(): string {
    return this.root;
  }

  /** The built-in tools this run may offer: the fixed project tools plus the web tools that are configured. */
  toolDefinitions(): readonly unknown[] {
    // On the gateway the three tools are always in the list, in one place with one wording, so the list never changes with Settings.
    const all = [...projectToolDefinitions, ...(this.gateway ? GATEWAY_TOOL_DEFINITIONS : webToolDefinitionsFor(this.web?.availability() ?? { search: false, fetch: false }))];
    const scoped = this.toolFilter ? all.filter((definition) => this.toolFilter!.has((definition as { name: string }).name)) : all;
    // A denied tool is left out of the list too, so the model is never shown a tool its own policies forbid (O8).
    const offered = scoped.filter((definition) => !policyDenies(this.policies, 'tool', (definition as { name: string }).name));
    // A model that is not told the shell writes Windows commands into Git Bash, and reads their failures as its own.
    const shell = shellNote();
    const described = shell ? offered.map((definition) => ((definition as { name: string }).name === 'run_command' ? { ...(definition as object), description: `${(definition as { description: string }).description} ${shell}` } : definition)) : offered;
    return orderEditTools(described, this.preferredEditStyle);
  }

  /** Limit edit schemas to the files assigned to this task. Execution guards remain in place as the backstop. */
  toolDefinitionsForScope(scope: readonly string[] = []): readonly unknown[] {
    const definitions = this.toolDefinitions();
    if (scope.length === 0) return definitions;
    return definitions.map((definition) => {
      if (!definition || typeof definition !== 'object') return definition;
      const record = definition as { name?: string; parameters?: { properties?: Record<string, unknown> } };
      if ((!EDIT_TOOLS.has(record.name ?? '') && record.name !== 'preview_file_edit') || !record.parameters?.properties) return definition;
      const properties = { ...record.parameters.properties };
      for (const key of ['path', 'from', 'to']) {
        if (properties[key] && typeof properties[key] === 'object') {
          const schema = properties[key] as { description?: string };
          properties[key] = { ...schema, description: `${schema.description ?? 'Project-relative path.'} Task scope: ${scope.join(', ')}. Keep edits inside these paths; KAI enforces this scope.` };
        }
      }
      return { ...record, parameters: { ...record.parameters, properties } };
    });
  }

  policy(name: string, autonomy: AutonomyMode): ProjectToolPolicy {
    // A policy only ever forbids (O8): checked before every other rule, so it overrides every access mode.
    const denied = policyDenies(this.policies, 'tool', name);
    if (denied) return { decision: 'deny', reason: `Your policies forbid the tool ${name}${denied.note ? `: ${denied.note}` : ''}.` };
    // `diagnostics` runs the project's TypeScript compiler without a shell and with --noEmit, so it only reads.
    if (name === 'view_image' || name === 'read_file' || name === 'outline_file' || name === 'search_files' || name === 'find_definition' || name === 'find_usages' || name === 'list_files' || name === 'diagnostics' || name === 'list_project_checks' || name === 'find_related_tests' || name === 'review_task_changes' || name === 'preview_file_edit') return { decision: 'allow' };
    // The plan is the model's own note about where the task has got to, and KAI reads it to decide whether a task
    // is finished — so it is allowed at every level, plan mode included. It writes `.kai/plan.json` and nothing
    // else: it cannot touch project source. Without this line it fell through to the deny below as an unknown tool,
    // and every API-run plan was refused, which left the finish signal with nothing to read.
    if (name === 'update_plan') return { decision: 'allow' };
    // Both only ever ask or read; neither can touch a project file. `direct-provider-runtime.ts` intercepts them
    // before they would reach `execute()` below — `ask_user` to raise the question through the approval port,
    // `explore` to run its own bounded read-only sub-loop — so allowing them here only governs whether the model
    // is offered the tool at all, which is also how nesting is prevented: a nested explore run is simply never
    // given these two tool definitions.
    if (name === 'ask_user' || name === 'explore' || name === 'task') return { decision: 'allow' };
    // Web tools only read public pages; they never touch a project file. They are allowed in every mode unless the
    // user switched them off, and Custom access can still require a decision when the network permission is off.
    if (this.gateway && GATEWAY_TOOLS.has(name)) {
      if (name === 'project_search') return { decision: 'allow' };
      // A web call leaves the machine, so Custom access that has not allowed the network is asked first.
      if (autonomy === 'custom' && !this.customPermissions.network) {
        return { decision: 'ask', title: name === 'web_search' ? 'Search the web?' : 'Read a web page?', detail: 'This reads a public web address through your gateway. It does not change project files.', risk: 'low' };
      }
      return { decision: 'allow' };
    }
    if (WEB_TOOLS.has(name)) {
      const available = this.web?.availability();
      if (!available || (name === 'web_search' ? !available.search : !available.fetch)) {
        return {
          decision: 'deny',
          reason: name === 'web_search' ? 'Web search is switched off in Settings.' : 'Web fetch is switched off in Settings.',
        };
      }
      if (autonomy === 'custom' && !this.customPermissions.network) {
        return {
          decision: 'ask',
          title: name === 'web_search' ? 'Search the web?' : 'Read a web page?',
          detail: 'This reads a public web address. It does not change project files.',
          risk: 'low',
        };
      }
      return { decision: 'allow' };
    }
    if (name === 'project_servers') return { decision: 'allow' };
    if (name === 'stop_project_server') {
      if (autonomy === 'plan') return { decision: 'deny', reason: 'Plan mode does not stop programs.' };
      if (autonomy === 'full' || autonomy === 'autoEdit') return { decision: 'allow' };
      if (autonomy === 'custom' && this.customPermissions.shellCommand) return { decision: 'allow' };
      return { decision: 'ask', title: 'Stop this project\'s dev server?', detail: 'Only a server running from inside this project\'s folder can be stopped. Start it again afterwards with the project\'s dev command.', risk: 'medium' };
    }
    if (name === 'run_command') {
      if (autonomy === 'plan') {
        this.refusedForPlanMode = true;
        return { decision: 'deny', reason: 'Plan mode does not allow shell commands.' };
      }
      if (autonomy === 'full') return { decision: 'allow' };
      if (autonomy === 'custom' && this.customPermissions.shellCommand) return { decision: 'allow' };
      return {
        decision: 'ask',
        title: 'Run a project command?',
        detail: 'Commands run with your user permissions and can access resources outside the project. Review the exact command and working directory before allowing it.',
        risk: 'high',
      };
    }
    if (!EDIT_TOOLS.has(name)) {
      return { decision: 'deny', reason: `Unknown project tool: ${name}.` };
    }
    if (autonomy === 'plan') {
      this.refusedForPlanMode = true;
      return { decision: 'deny', reason: `The current plan mode does not allow ${name}.` };
    }
    // Removing a file is the one edit that cannot be undone by another edit, so only Full access skips the question.
    if (name === 'delete_file') {
      if (autonomy === 'full' || (autonomy === 'custom' && this.customPermissions.workspaceEdit)) return { decision: 'allow' };
      return {
        decision: 'ask',
        title: 'Delete a project file?',
        detail: 'The model asked to delete a project file. A checkpoint can bring it back, but review the path before allowing it.',
        risk: 'medium',
      };
    }
    if (autonomy === 'autoEdit' || autonomy === 'full') return { decision: 'allow' };
    if (autonomy === 'custom' && this.customPermissions.workspaceEdit) return { decision: 'allow' };
    return {
      decision: 'ask',
      title: name === 'create_file' ? 'Create a project file?' : 'Edit a project file?',
      detail: 'The model requested a project file change. Review the tool arguments before allowing it.',
      risk: 'medium',
    };
  }

  async execute(name: string, rawInput: unknown, signal?: AbortSignal): Promise<ProjectToolExecution> {
    let result = await this.executeTool(name, rawInput, signal);
    if (result.ok && (EDIT_TOOLS.has(name) || name === 'run_command')) this.editsMade += 1;
    if (result.ok && EDIT_TOOLS.has(name)) this.uncheckedEdits = true;
    if (result.ok && (this.formatAfterEdit || this.checkAfterEdit)) {
      const files = editedPaths(name, rawInput, result.output);
      if (files.length > 0) {
        const care = await aftercare(await this.projectRoot(), files, { format: this.formatAfterEdit, check: this.checkAfterEdit, checkTooSlow: this.checkTooSlow, ...(signal ? { signal } : {}) });
        if (care.tooSlow) this.checkTooSlow = true;
        // A clean check is a check: the model need not be reminded to run one for these edits.
        if (care.checked && care.errors.length === 0) this.uncheckedEdits = false;
        result = { ...result, output: withAftercare(result.output, care) };
        return result;
      }
    }
    // A check that ran and failed was still run: the model has its answer.
    if (name === 'run_command' || name === 'diagnostics') this.uncheckedEdits = false;
    return result;
  }

  /** For a run that has no way to run commands because KAI checks its work afterwards. */
  noCheckReminder(): void {
    this.checkAsked = true;
  }

  /**
   * What to say to a model that is about to finish with changes it never checked, once per run, and only where the
   * project has something to check them with. Null otherwise.
   */
  async checkReminder(): Promise<string | null> {
    if (!this.uncheckedEdits || this.checkAsked) return null;
    const scripts = await fs.readFile(path.join(this.root, 'package.json'), 'utf8')
      .then((text) => Object.keys((JSON.parse(text) as { scripts?: Record<string, unknown> }).scripts ?? {}), () => [] as string[])
      .catch(() => [] as string[]);
    const other = await Promise.all(['pytest.ini', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'Makefile'].map((file) => fs.access(path.join(this.root, file)).then(() => true, () => false)));
    if (!scripts.some((name) => /^(?:test|build|check|typecheck|lint)(?::|$)/.test(name)) && !other.some(Boolean)) return null;
    this.checkAsked = true;
    return 'Before you finish: you changed files and have not checked them since. Run the project’s tests or build now, or say plainly why you cannot. Then give your answer.';
  }

  /** Extra help after a missed edit: where the text it meant really is, for every model. A missed edit is where a
   *  correction has to come from, and the closest-lines hint is what lets a strong model re-edit surgically instead of
   *  stalling. It is length-capped in edit-feedback.ts, so it is cheap even for a large-context model. */
  private editHint(hint: () => string): string {
    return ` ${hint()}`;
  }

  /** A model that keeps writing a whole file out again spends its window on it, and drops lines as it goes. */
  private noteRewrite(file: string, before: string | undefined, after: string): string | undefined {
    if (!this.outputLimit || before === undefined || before.length < LARGE_FILE_CHARS || after.length < before.length * 0.8) return undefined;
    const count = (this.largeWriteCounts.get(file) ?? 0) + 1;
    this.largeWriteCounts.set(file, count);
    return count >= 2 ? 'You have written this whole file out again. For small changes, use replace_in_file or multi_edit.' : undefined;
  }

  private async executeTool(name: string, sent: unknown, signal?: AbortSignal): Promise<ProjectToolExecution> {
    const rawInput = repairToolArguments(name, withDeclaredNames(sent));
    try {
      if (name === 'view_image') return await this.viewImage(deleteFileInputSchema.parse(rawInput));
      if (name === 'read_file') return await this.readFile(readFileInputSchema.parse(rawInput));
      if (name === 'outline_file') return await this.outline(outlineInputSchema.parse(rawInput));
      if (name === 'search_files') return await this.searchFiles(searchFilesInputSchema.parse(rawInput));
      if (name === 'find_definition' || name === 'find_usages') {
        const input = findSymbolInputSchema.parse(rawInput);
        const find = name === 'find_definition' ? findDefinitions : findUsages;
        return { ok: true, output: await find(await this.projectRoot(), input.name, { path: input.path, signal }) };
      }
      if (name === 'replace_in_file') return await this.replaceInFile(replaceInFileInputSchema.parse(rawInput));
      if (name === 'create_file') return await this.createFile(createFileInputSchema.parse(rawInput));
      if (name === 'list_files') return await this.listFiles(listFilesInputSchema.parse(rawInput));
      if (name === 'multi_edit') return await this.multiEdit(multiEditInputSchema.parse(rawInput));
      if (name === 'apply_patch') return await this.applyPatch(applyPatchInputSchema.parse(rawInput));
      if (name === 'write_file') return await this.writeFile(writeFileInputSchema.parse(rawInput));
      if (name === 'preview_file_edit') return await this.previewFileEdit(writePreviewInputSchema.parse(rawInput));
      if (name === 'apply_previewed_edit') return await this.applyPreviewedEdit(applyPreviewInputSchema.parse(rawInput));
      if (name === 'move_file') return await this.moveFile(moveFileInputSchema.parse(rawInput));
      if (name === 'delete_file') return await this.deleteFile(deleteFileInputSchema.parse(rawInput));
      if (name === 'run_command') return await this.runCommand(runCommandInputSchema.parse(rawInput), signal);
      if (name === 'project_servers') {
        const root = await this.projectRoot();
        const servers = await listProjectServers(root);
        return { ok: true, output: { servers: servers.map((server) => ({ pid: server.pid, ports: server.ports, folder: path.relative(root, server.folder) || '.', started_at: server.startedAt, command: server.command.slice(0, 300) })), note: servers.length ? 'These are dev servers running from inside this project. Reuse one rather than starting another in the same folder; stop_project_server stops one that is broken.' : 'No dev server is running from this project.' } };
      }
      if (name === 'stop_project_server') {
        const input = stopProjectServerInputSchema.parse(rawInput ?? {});
        const outcome = await stopProjectServer(await this.projectRoot(), input);
        return { ok: outcome.ok, output: outcome.ok ? { stopped: outcome.stopped.map((server) => server.pid), message: outcome.message } : { error: outcome.message } };
      }
      if (name === 'diagnostics') {
        const input = diagnosticsInputSchema.parse(rawInput ?? {});
        if (input.path) await this.resolveInsideProject(input.path, false);
        const result = await runTypeDiagnostics(await this.projectRoot(), { path: input.path, signal });
        return { ok: result.ok, output: result };
      }
      if (name === 'list_project_checks') return { ok: true, output: await this.listProjectChecks() };
      if (name === 'find_related_tests') return { ok: true, output: await this.findRelatedTests(relatedTestsInputSchema.parse(rawInput)) };
      if (name === 'review_task_changes') return { ok: true, output: await this.reviewTaskChanges() };
      if (this.gateway && GATEWAY_TOOLS.has(name)) {
        // The gateway's answer, or its refusal, goes to the model as the result text: a failed web call does not fail the step.
        const asked = (rawInput ?? {}) as { query?: unknown; url?: unknown };
        const gateway = this.gateway;
        if (name === 'fetch_url') {
          const url = typeof asked.url === 'string' ? asked.url.trim() : '';
          return { ok: true, output: url ? { result: await gateway.fetchUrl(url, signal), trust: 'untrusted' } : 'fetch_url needs "url".' };
        }
        const query = typeof asked.query === 'string' ? asked.query.trim() : '';
        if (!query) return { ok: true, output: `${name} needs "query".` };
        return name === 'web_search'
          ? { ok: true, output: { result: await gateway.webSearch(query, signal), trust: 'untrusted' } }
          : { ok: true, output: await gateway.projectSearch(query, signal) };
      }
      if (name === 'web_search') {
        const input = webSearchToolInputSchema.parse(rawInput);
        const web = this.web;
        if (!web) return toolFailure('Web search is not available in this run.');
        try {
          const results = await web.search(input.query, input.limit, signal);
          return { ok: true, output: { query: input.query, results, trust: 'untrusted' } };
        } catch (error) {
          return toolFailure(error instanceof Error ? error.message : String(error));
        }
      }
      if (name === 'web_fetch') {
        const input = webFetchToolInputSchema.parse(rawInput);
        const web = this.web;
        if (!web) return toolFailure('Web fetch is not available in this run.');
        try {
          const page = await web.fetch(input.url, input.max_chars, signal);
          return { ok: true, output: { ...page, trust: 'untrusted' } };
        } catch (error) {
          return toolFailure(error instanceof Error ? error.message : String(error));
        }
      }
      if (name === 'update_plan') {
        const given = (rawInput as { items?: unknown } | null | undefined)?.items;
        if (!Array.isArray(given) || given.length === 0) {
          return toolFailure('Plan not recorded: update_plan needs "items", a non-empty list of steps. Send the whole plan, for example {"items":[{"text":"Add the sidebar component","state":"active"},{"text":"Wire it into the page","state":"pending"}]}. state is "pending", "active" or "done".');
        }
        return await this.updatePlan(updatePlanInputSchema.parse(rawInput));
      }
      // Both are handled earlier, in `direct-provider-runtime.ts`'s `executeToolCalls`, before a call ever reaches
      // here — `ask_user` needs the approval port to put the question to a person, and `explore` needs the
      // provider runtime to run its nested sub-loop. Reaching this branch means that interception was skipped.
      if (name === 'ask_user' || name === 'explore' || name === 'task') {
        return toolFailure(`${name} must be handled by the run loop, not called directly.`);
      }
      return toolFailure(`Unknown project tool: ${name}.`);
    } catch (error) {
      if (error instanceof z.ZodError) return toolFailure(`${describeArgumentError(name, rawInput, error)}${argumentHint(name, rawInput)}`);
      return toolFailure(error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * Records the plan for this task. The whole list is replaced each time, so the model reports the plan as it now
   * stands rather than a diff it could get wrong.
   *
   * The reply says how many are done, which is the one thing the model needs back: it is what tells a model that has
   * lost the thread whether it is finished, without it having to remember.
   */
  private async updatePlan(input: z.infer<typeof updatePlanInputSchema>): Promise<ProjectToolExecution> {
    if (!this.conversationId) return toolFailure('This run has no conversation to keep a plan for.');
    // A run whose edits were refused for plan mode, and that has made none, cannot honestly report new steps as done.
    // Refusing it tells the model the truth about where it stands instead of letting it tick everything off.
    if (this.refusedForPlanMode && this.editsMade === 0) {
      const before = await readPlan(this.root, this.conversationId);
      const doneBefore = before?.items.filter((item) => item.state === 'done').length ?? 0;
      const doneNow = input.items.filter((item) => item.state === 'done').length;
      if (doneNow > doneBefore) {
        return toolFailure(`Plan not updated: edits were refused in this run (plan mode) and no file has been changed, so no new step can be marked done. Keep those steps as they were and say what blocked you.`);
      }
    }
    const recorded = await readPlan(this.root, this.conversationId);
    const newlyDone = input.items.filter((item) => item.state === 'done' && !recorded?.items.some((old) => old.text === item.text && old.state === 'done'));
    if (recorded && this.editsAtPlan === this.editsMade && !this.tickRefused && newlyDone.some((item) => CHANGE_STEP.test(item.text))) {
      this.tickRefused = true;
      return toolFailure(`Plan not updated: “${newlyDone.find((item) => CHANGE_STEP.test(item.text))!.text}” describes a change, but nothing has been changed or run since you last recorded the plan. Mark a step done only after its change exists. If it really is already done, record the plan again.`);
    }
    const plan = await writePlan(this.root, this.conversationId, input.items, new Date().toISOString());
    this.editsAtPlan = this.editsMade;
    const done = plan.items.filter((item) => item.state === 'done').length;
    const open = plan.items.length - done;
    return {
      ok: true,
      output: {
        summary: `Plan recorded: ${done} of ${plan.items.length} done${open > 0 ? `, ${open} still to do` : ', nothing outstanding'}.`,
        items: plan.items,
      },
    };
  }

  private async viewImage(input: { path: string }): Promise<ProjectToolExecution> {
    const target = await this.resolveInsideProject(input.path, true);
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw new Error(`${input.path} is not a file.`);
    const limit = 8 * 1024 * 1024;
    if (stat.size > limit) throw new Error(`Image exceeds the ${limit} byte limit.`);
    const bytes = await fs.readFile(target);
    if (bytes.length > limit) throw new Error(`Image exceeds the ${limit} byte limit.`);
    const mimeType = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'image/png'
      : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'image/jpeg'
      : /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('ascii')) ? 'image/gif'
      : bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP' ? 'image/webp' : undefined;
    if (!mimeType) throw new Error('Unsupported image: use PNG, JPEG, GIF or WebP.');
    return { ok: true, output: { path: normalizeRelative(input.path), content: [{ type: 'image', mimeType, data: bytes.toString('base64') }] } };
  }

  private async outline(input: z.infer<typeof outlineInputSchema>): Promise<ProjectToolExecution> {
    const target = await this.resolveInsideProject(input.path, true);
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw new Error(`${input.path} is not a file.`);
    if (stat.size > MAX_READ_BYTES) throw new Error(`${input.path} is ${stat.size} bytes; the outline limit is ${MAX_READ_BYTES} bytes.`);
    const outline = outlineFile(input.path, await fs.readFile(target, 'utf8'));
    return {
      ok: true,
      output: outline.length
        ? outline.map((entry) => `${entry.line}: ${entry.text}`).join('\n')
        : `No declarations found in ${input.path}: it is empty, or not a language KAI outlines. Use read_file.`,
    };
  }

  private async readFile(input: z.infer<typeof readFileInputSchema>): Promise<ProjectToolExecution> {
    const { target } = await this.resolveForRead(input.path);
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw new Error(`${input.path} is not a file.`);
    if (stat.size > MAX_READ_BYTES) {
      throw new Error(`${input.path} is ${stat.size} bytes; the read limit is ${MAX_READ_BYTES} bytes.`);
    }
    const content = await fs.readFile(target, 'utf8');
    if (looksBinary(content)) {
      // Named for what it is: an agent handed an image used to be told only that the file was not UTF-8 text, so it
      // tried the next thing it could think of — once, a browser — instead of saying it could not see the picture.
      const image = IMAGE_FILE.test(input.path) ? ` It is an image (${path.extname(input.path).slice(1).toLowerCase()}), and this tool reads text: use view_image to inspect it.` : '';
      throw new Error(`${input.path} does not appear to be a UTF-8 text file.${image}`);
    }
    const lines = content.split(/\r?\n/);
    const start = input.start_line ?? 1;
    const unranged = input.end_line === undefined;
    const defaultLines = this.outputLimit ? OWN_MODEL_DEFAULT_READ_LINES : MAX_READ_LINES;
    const requestedEnd = input.end_line ?? Math.min(lines.length, start + defaultLines - 1);
    const end = Math.min(requestedEnd, start + MAX_READ_LINES - 1, lines.length);
    if (start > lines.length) {
      return { ok: true, output: { path: normalizeRelative(input.path), startLine: start, endLine: start - 1, totalLines: lines.length, text: '' } };
    }
    const relative = normalizeRelative(input.path);
    const hash = contentHash(content);
    const repeat = this.reads.repeatOf(relative, hash, start, end);
    if (repeat) {
      return { ok: true, output: { path: relative, startLine: start, endLine: end, totalLines: lines.length, text: '', unchanged: true, note: repeatedReadNote(relative, repeat) } };
    }
    this.reads.record(relative, hash, start, end);
    const clipLine = (line: string): string => (this.outputLimit && line.length > OWN_MODEL_LINE_CHARS ? `${line.slice(0, OWN_MODEL_LINE_CHARS)}... [line cut, ${line.length} characters]` : line);
    const selected = lines.slice(start - 1, end).map((line, index) => `${start + index}: ${clipLine(line)}`).join('\n');
    // A model on its own hardware is told how to read less next time, where it can see the file is bigger than the reply.
    const more = this.outputLimit && unranged && end < lines.length
      ? `Showing lines ${start}-${end} of ${lines.length}. Use outline_file for the file's shape, search_files to find a line, or read_file with start_line and end_line for another part.`
      : undefined;
    return {
      ok: true,
      output: {
        path: normalizeRelative(input.path),
        startLine: start,
        endLine: Math.max(start, end),
        totalLines: lines.length,
        text: selected,
        truncated: end < lines.length,
        ...(more ? { note: more } : {}),
      },
    };
  }

  private async searchFiles(input: z.infer<typeof searchFilesInputSchema>): Promise<ProjectToolExecution> {
    const { target, base: root, prefix } = await this.resolveForRead(input.path ?? '.');
    const stat = await fs.stat(target);
    const maxResults = input.max_results ?? 20;
    const needle = input.query.toLocaleLowerCase();
    let pattern: RegExp | undefined;
    if (input.regex) {
      try {
        pattern = new RegExp(input.query, 'i');
      } catch (error) {
        throw new Error(`Invalid regular expression: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const globPattern = input.glob ? globToRegExp(input.glob) : undefined;
    const walked = stat.isDirectory() ? await this.collectTextFiles(target, MAX_SEARCH_FILES) : { files: [target], stopped: false };
    const candidates = walked.files;
    const files = globPattern
      ? candidates.filter((file) => globPattern.test(normalizeRelative(path.relative(root, file))))
      : candidates;
    const matches: Array<{ path: string; line: number; text: string }> = [];

    const skipped: string[] = [];
    for (const file of files) {
      if (matches.length >= maxResults) break;
      const fileStat = await fs.stat(file);
      if (fileStat.size > MAX_SEARCH_FILE_BYTES) {
        skipped.push(prefix + normalizeRelative(path.relative(root, file)));
        continue;
      }
      let content: string;
      try {
        content = await fs.readFile(file, 'utf8');
      } catch {
        continue;
      }
      if (looksBinary(content)) continue;
      const lines = content.split(/\r?\n/);
      for (let index = 0; index < lines.length && matches.length < maxResults; index += 1) {
        if (pattern ? pattern.test(lines[index]) : lines[index].toLocaleLowerCase().includes(needle)) {
          matches.push({
            path: prefix + normalizeRelative(path.relative(root, file)),
            line: index + 1,
            text: lines[index].slice(0, 500),
          });
        }
      }
    }

    return {
      ok: true,
      output: {
        query: input.query,
        matches,
        truncated: walked.stopped || matches.length >= maxResults,
        ...searchNotice(walked.stopped, skipped),
      },
    };
  }

  private async replaceInFile(input: z.infer<typeof replaceInFileInputSchema>): Promise<ProjectToolExecution> {
    const target = await this.resolveInsideProject(input.path, true);
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw new Error(`${input.path} is not a file.`);
    if (stat.size > MAX_EDIT_FILE_BYTES) throw new Error(`${input.path} is too large to edit safely.`);
    const root = await this.projectRoot();
    const opened = await readProjectFile(root, input.path);
    // Matched with one kind of line ending. A model writes plain new lines, so in a file with Windows endings no
    // text of more than one line was ever found. The file is written back with the endings it had.
    const content = withPlainNewlines(opened.content);
    const { oldText, newText, repaired, spacingAdjusted } = matchEdit(content, withPlainNewlines(input.old_text), withPlainNewlines(input.new_text));
    if (oldText === newText) throw new Error(SAME_TEXT);
    const occurrences = countOccurrences(content, oldText);
    if (occurrences === 0) throw this.failedEditError(input.path, content, input.old_text, `The exact old_text was not found in ${input.path}.${this.editHint(() => closestRegion(content, oldText))}`);
    if (!input.replace_all && occurrences !== 1) {
      throw new Error(`The exact old_text occurs ${occurrences} times in ${input.path}; make it unique or set replace_all.${this.editHint(() => matchLines(content, oldText))}`);
    }
    const next = input.replace_all
      ? content.split(oldText).join(newText)
      : content.replace(oldText, () => newText);
    await writeProjectFile(root, input.path, next, { expectedHash: opened.hash, eol: opened.eol, bom: opened.bom });
    const syntaxNotice = this.outputLimit ? await parseNotice(opened.content, next, input.path) : undefined;
    const notice = [repaired ? REPAIRED_EDIT : '', spacingAdjusted ? 'Matched old_text ignoring spacing differences. Check the changed lines.' : '', syntaxNotice ?? ''].filter(Boolean).join(' ');
    return {
      ok: true,
      output: {
        path: normalizeRelative(input.path),
        replacements: input.replace_all ? occurrences : 1,
        occurrences,
        ...(notice ? { kaiNotice: notice } : {}),
      },
      changedFile: {
        path: normalizeRelative(input.path),
        action: 'edited',
        summary: `Replaced ${input.replace_all ? occurrences : 1} occurrence(s) in ${input.path}.`,
        diff: unifiedDiff(normalizeRelative(input.path), content, next),
      },
    };
  }

  private failedEditError(filePath: string, content: string, oldText: string, original: string): Error {
    const hash = createHash('sha256').update(content).digest('hex');
    const previous = this.failedEdits.get(filePath);
    if (previous?.hash === hash && previous.oldText === oldText) {
      const region = closestRegion(content, oldText);
      return new Error(`You already sent exactly this text and it was not found; the file has not changed; do not send it again; call read_file for the lines named (${region}) and copy the lines exactly.`);
    }
    this.failedEdits.delete(filePath);
    this.failedEdits.set(filePath, { hash, oldText });
    if (this.failedEdits.size > 50) this.failedEdits.delete(this.failedEdits.keys().next().value!);
    return new Error(original);
  }

  private async createFile(input: z.infer<typeof createFileInputSchema>): Promise<ProjectToolExecution> {
    const target = await this.resolveInsideProject(input.path, false);
    try {
      // A new file often belongs in a new folder; without this a model needs a shell command just to make one.
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, input.content, { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST') {
        throw new Error(`${input.path} already exists. Use replace_in_file for an existing file.`);
      }
      throw error;
    }
    const syntaxNotice = this.outputLimit ? await parseNotice(undefined, input.content, input.path) : undefined;
    return {
      ok: true,
      output: { path: normalizeRelative(input.path), created: true, bytes: Buffer.byteLength(input.content, 'utf8'), ...(syntaxNotice ? { kaiNotice: syntaxNotice } : {}) },
      changedFile: {
        path: normalizeRelative(input.path),
        action: 'created',
        summary: `Created ${input.path}.`,
        diff: unifiedDiff(normalizeRelative(input.path), '', input.content),
      },
    };
  }

  private async listFiles(input: z.infer<typeof listFilesInputSchema>): Promise<ProjectToolExecution> {
    const { target, base: root, prefix } = await this.resolveForRead(input.path ?? '.');
    if (!(await fs.stat(target)).isDirectory()) throw new Error(`${input.path} is not a directory.`);
    const pattern = input.pattern ? globToRegExp(input.pattern) : undefined;
    const limit = input.max_results ?? 200;
    // A pattern that begins with folders is looked for in them, not by walking the whole project first.
    const under = await this.patternFolder(target, root, input.pattern);
    const walked = await this.collectTextFiles(under, MAX_LIST_WALK_FILES);
    const all = walked.files
      .map((file) => normalizeRelative(path.relative(root, file)))
      .filter((file) => !pattern || pattern.test(file))
      .sort()
      .map((file) => prefix + file);
    return {
      ok: true,
      output: {
        files: all.slice(0, limit),
        total: all.length,
        truncated: walked.stopped || all.length > limit,
        ...(walked.stopped ? { kaiNotice: `Only the first ${MAX_LIST_WALK_FILES} files were looked at, so this list may be incomplete. Give a folder as path to search inside it.` } : {}),
      },
    };
  }

  private async listProjectChecks(): Promise<unknown> {
    const root = await this.projectRoot();
    const checks: Array<{ name: string; command: string; source: string }> = [];
    try {
      const manifest = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown>; packageManager?: string };
      const requestedRunner = manifest.packageManager?.split('@')[0] || 'npm';
      const runner = ['npm', 'pnpm', 'yarn', 'bun'].includes(requestedRunner) ? requestedRunner : 'npm';
      for (const [name, value] of Object.entries(manifest.scripts ?? {})) {
        if (typeof value !== 'string' || !/^(?:test|check|typecheck|lint|build|format)(?::|$)/i.test(name) || !/^[a-z0-9:_-]+$/i.test(name)) continue;
        checks.push({ name, command: runner === 'npm' ? `npm run ${name}` : `${runner} ${name}`, source: 'package.json' });
      }
    } catch { /* no usable package manifest */ }
    const ecosystems: Array<[string, string, string]> = [
      ['Cargo.toml', 'Rust tests', 'cargo test'], ['go.mod', 'Go tests', 'go test ./...'],
      ['pyproject.toml', 'Python tests', 'python -m pytest'], ['pytest.ini', 'Python tests', 'python -m pytest'],
      ['Makefile', 'Make targets', 'make'],
    ];
    for (const [file, name, command] of ecosystems) {
      if (await fs.access(path.join(root, file)).then(() => true, () => false) && !checks.some((item) => item.source === file)) {
        checks.push({ name, command, source: file });
      }
    }
    return { checks, note: 'Commands are discovered from project files and were not run. Use run_command only when the current access mode permits it.' };
  }

  private async findRelatedTests(input: z.infer<typeof relatedTestsInputSchema>): Promise<unknown> {
    const root = await this.projectRoot();
    const source = normalizeRelative(input.path);
    await this.resolveInsideProject(input.path, true);
    const basename = path.posix.basename(source).replace(/\.[^.]+$/, '').toLowerCase();
    const candidates = await this.collectTextFiles(root, MAX_SEARCH_FILES);
    const tests = candidates.files.map((file) => normalizeRelative(path.relative(root, file)))
      .filter((file) => isTestFilePath(file))
      .map((file) => ({ path: file, score: relatedTestScore(file, basename) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
      .slice(0, 30);
    return { source, candidates: tests, note: tests.length ? 'These are filename-based candidates only; inspect them to confirm they test this source.' : 'No test file matched this source filename.' };
  }

  private async reviewTaskChanges(): Promise<unknown> {
    const root = await this.projectRoot();
    try {
      const [status, diff] = await Promise.all([
        execFileAsync('git', ['status', '--porcelain=v1', '--untracked-files=all'], { cwd: root, windowsHide: true, timeout: 15_000, maxBuffer: 2 * 1024 * 1024 }),
        execFileAsync('git', ['diff', '--no-ext-diff', '--unified=3', 'HEAD', '--'], { cwd: root, windowsHide: true, timeout: 30_000, maxBuffer: 2 * 1024 * 1024 }),
      ]);
      const changed = status.stdout.split(/\r?\n/).filter(Boolean).map((line) => ({
        state: line.slice(0, 2).trim() || '??', path: line.slice(3), untracked: line.startsWith('??'),
      }));
      const text = diff.stdout;
      return {
        isRepository: true,
        changed,
        diff: text.slice(0, MAX_REVIEW_DIFF_CHARS),
        truncated: text.length > MAX_REVIEW_DIFF_CHARS,
        note: 'Read-only review. Untracked files are listed but their contents are not in the Git diff; inspect them with read_file if needed.',
      };
    } catch (error) {
      const value = error as { code?: string; stderr?: string; message?: string };
      if (String(value.code) === '128') return { isRepository: false, changed: [], diff: '', note: 'This project is not a Git repository.' };
      throw new Error(`Could not review Git changes: ${(value.stderr || value.message || 'git diff failed').toString().trim()}`);
    }
  }

  private async applyPatch(input: z.infer<typeof applyPatchInputSchema>): Promise<ProjectToolExecution> {
    const { ops } = parseApplyPatch(input.patch);
    const results: ProjectToolExecution[] = [];
    // Like multi_edit, every hunk for an update is prepared before that file is written.
    // Earlier files may already have changed if a later file fails.
    for (const [opIndex, op] of ops.entries()) {
      try {
        if (op.kind === 'add') results.push(await this.createFile({ path: op.path, content: op.content }));
        else if (op.kind === 'delete') results.push(await this.deleteFile({ path: op.path }));
        else {
          if (op.hunks.some((hunk) => !hunk.oldText)) throw new Error(`an insertion needs context to locate it uniquely.`);
          results.push(await this.multiEdit({
            path: op.path,
            edits: op.hunks.map((hunk) => ({ old_text: hunk.oldText, new_text: hunk.newText })),
          }));
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        const applied = opIndex > 0 ? ` File operations 1-${opIndex} were already applied; do not resend them.` : '';
        throw new Error(`apply_patch operation ${opIndex + 1} of ${ops.length} (${op.kind === 'update' ? 'Update File' : op.kind === 'add' ? 'Add File' : 'Delete File'} ${op.path}) failed: ${detail}${applied}`);
      }
    }
    return {
      ok: true,
      output: { files: results.map((result) => result.output), summary: `Applied ${ops.length} file operation(s).` },
      ...(results[0]?.changedFile ? { changedFile: results[0].changedFile } : {}),
    };
  }

  private async multiEdit(input: z.infer<typeof multiEditInputSchema>): Promise<ProjectToolExecution> {
    const target = await this.resolveInsideProject(input.path, true);
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw new Error(`${input.path} is not a file.`);
    if (stat.size > MAX_EDIT_FILE_BYTES) throw new Error(`${input.path} is too large to edit safely.`);
    const root = await this.projectRoot();
    const opened = await readProjectFile(root, input.path);
    let content = withPlainNewlines(opened.content);
    let replacements = 0;
    let repairedEdits = 0;
    let spacingAdjustedEdits = 0;
    for (const [index, edit] of input.edits.entries()) {
      const { oldText, newText, repaired, spacingAdjusted } = matchEdit(content, withPlainNewlines(edit.old_text), withPlainNewlines(edit.new_text));
      if (repaired) repairedEdits += 1;
      if (spacingAdjusted) spacingAdjustedEdits += 1;
      if (oldText === newText) throw new Error(`Edit ${index + 1}: ${SAME_TEXT} No edits were applied.`);
      const occurrences = countOccurrences(content, oldText);
      if (occurrences === 0) throw this.failedEditError(input.path, content, edit.old_text, `Edit ${index + 1}: the exact old_text was not found in ${input.path}. No edits were applied.${this.editHint(() => closestRegion(content, oldText))}`);
      if (!edit.replace_all && occurrences !== 1) {
        throw new Error(`Edit ${index + 1}: old_text occurs ${occurrences} times in ${input.path}; make it unique or set replace_all. No edits were applied.${this.editHint(() => matchLines(content, oldText))}`);
      }
      content = edit.replace_all ? content.split(oldText).join(newText) : content.replace(oldText, () => newText);
      replacements += edit.replace_all ? occurrences : 1;
    }
    await writeProjectFile(root, input.path, content, { expectedHash: opened.hash, eol: opened.eol, bom: opened.bom });
    const syntaxNotice = this.outputLimit ? await parseNotice(opened.content, content, input.path) : undefined;
    const notice = [repairedEdits ? REPAIRED_EDIT : '', spacingAdjustedEdits ? 'Matched old_text ignoring spacing differences. Check the changed lines.' : '', syntaxNotice ?? ''].filter(Boolean).join(' ');
    return {
      ok: true,
      output: { path: normalizeRelative(input.path), edits: input.edits.length, replacements, ...(notice ? { kaiNotice: notice } : {}) },
      changedFile: {
        path: normalizeRelative(input.path),
        action: 'edited',
        summary: `Applied ${input.edits.length} edit(s) to ${input.path}.`,
        diff: unifiedDiff(normalizeRelative(input.path), withPlainNewlines(opened.content), content),
      },
    };
  }

  private async writeFile(input: z.infer<typeof writeFileInputSchema>): Promise<ProjectToolExecution> {
    const target = await this.resolveInsideProject(input.path, false);
    const root = await this.projectRoot();
    let existed = true;
    let expectedHash: string | null = null;
    let before = '';
    try {
      const stat = await fs.stat(target);
      if (!stat.isFile()) throw new Error(`${input.path} is not a file.`);
      expectedHash = (await readProjectFile(root, input.path)).hash;
    } catch (error) {
      if (!isMissingPathError(error)) throw error;
      existed = false;
    }
    if (existed) {
      const opened = await readProjectFile(root, input.path);
      if (opened.hash !== expectedHash) throw new FileConflictError(`${input.path} changed while the agent was preparing its edit.`);
      before = opened.content;
      if (withPlainNewlines(before) === withPlainNewlines(input.content)) throw new Error(`${input.path} already holds exactly this content, so nothing would change.`);
      await writeProjectFile(root, input.path, input.content, { expectedHash: opened.hash, eol: opened.eol, bom: opened.bom });
    } else {
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, input.content, { encoding: 'utf8', flag: 'wx' });
    }
    const syntaxNotice = this.outputLimit ? await parseNotice(existed ? before : undefined, input.content, input.path) : undefined;
    const rewriteNotice = this.noteRewrite(input.path, existed ? before : undefined, input.content);
    return {
      ok: true,
      output: { path: normalizeRelative(input.path), created: !existed, bytes: Buffer.byteLength(input.content, 'utf8'), ...((syntaxNotice || rewriteNotice) ? { kaiNotice: [syntaxNotice, rewriteNotice].filter(Boolean).join(' ') } : {}) },
      changedFile: {
        path: normalizeRelative(input.path),
        action: existed ? 'edited' : 'created',
        summary: `${existed ? 'Rewrote' : 'Created'} ${input.path}.`,
        diff: unifiedDiff(normalizeRelative(input.path), before, input.content),
      },
    };
  }

  private async previewFileEdit(input: z.infer<typeof writePreviewInputSchema>): Promise<ProjectToolExecution> {
    const target = await this.resolveInsideProject(input.path, true);
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw new Error(`${input.path} is not a file.`);
    if (stat.size > MAX_EDIT_FILE_BYTES) throw new Error(`${input.path} is too large to edit safely.`);
    const opened = await readProjectFile(await this.projectRoot(), input.path);
    const content = withPlainNewlines(input.content);
    if (content === withPlainNewlines(opened.content)) throw new Error(SAME_TEXT);
    const previewId = randomUUID();
    const diff = unifiedDiff(normalizeRelative(input.path), withPlainNewlines(opened.content), content);
    this.editPreviews.set(previewId, { path: normalizeRelative(input.path), hash: opened.hash, content, eol: opened.eol, bom: opened.bom, diff });
    while (this.editPreviews.size > 20) this.editPreviews.delete(this.editPreviews.keys().next().value!);
    return { ok: true, output: { preview_id: previewId, path: normalizeRelative(input.path), diff, note: 'No file was written. Review this diff before applying.' } };
  }

  private async applyPreviewedEdit(input: z.infer<typeof applyPreviewInputSchema>): Promise<ProjectToolExecution> {
    const preview = this.editPreviews.get(input.preview_id);
    if (!preview || preview.path !== normalizeRelative(input.path)) throw new Error('That preview is missing, expired, or belongs to a different file. Create a new preview.');
    const root = await this.projectRoot();
    await this.resolveInsideProject(input.path, true);
    const opened = await readProjectFile(root, input.path);
    if (opened.hash !== preview.hash) {
      this.editPreviews.delete(input.preview_id);
      throw new FileConflictError(`${input.path} changed after its preview was created. Read it again and make a new preview.`);
    }
    await writeProjectFile(root, input.path, preview.content, { expectedHash: preview.hash, eol: preview.eol, bom: preview.bom });
    this.editPreviews.delete(input.preview_id);
    const syntaxNotice = this.outputLimit ? await parseNotice(opened.content, preview.content, input.path) : undefined;
    return {
      ok: true,
      output: { path: normalizeRelative(input.path), applied: true, ...(syntaxNotice ? { kaiNotice: syntaxNotice } : {}) },
      changedFile: { path: normalizeRelative(input.path), action: 'edited', summary: `Applied reviewed preview to ${input.path}.`, diff: preview.diff },
    };
  }

  private async moveFile(input: z.infer<typeof moveFileInputSchema>): Promise<ProjectToolExecution> {
    const source = await this.resolveInsideProject(input.from, true);
    if (!(await fs.stat(source)).isFile()) throw new Error(`${input.from} is not a file.`);
    const destination = await this.resolveInsideProject(input.to, false);
    try {
      await fs.access(destination);
      throw new Error(`${input.to} already exists.`);
    } catch (error) {
      if (!isMissingPathError(error)) throw error;
    }
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.rename(source, destination);
    return {
      ok: true,
      output: { from: normalizeRelative(input.from), to: normalizeRelative(input.to) },
      changedFile: {
        path: normalizeRelative(input.to),
        action: 'edited',
        summary: `Moved ${input.from} to ${input.to}.`,
      },
    };
  }

  private async deleteFile(input: z.infer<typeof deleteFileInputSchema>): Promise<ProjectToolExecution> {
    const target = await this.resolveInsideProject(input.path, true);
    if (!(await fs.stat(target)).isFile()) throw new Error(`${input.path} is not a file. Directories are never deleted.`);
    const root = await this.projectRoot();
    const before = await readProjectFile(root, input.path).then((opened) => opened.content).catch(() => '');
    await fs.unlink(target);
    return {
      ok: true,
      output: { path: normalizeRelative(input.path), deleted: true },
      changedFile: {
        path: normalizeRelative(input.path),
        action: 'edited',
        summary: `Deleted ${input.path}.`,
        diff: unifiedDiff(normalizeRelative(input.path), before, ''),
      },
    };
  }

  private async runCommand(input: z.infer<typeof runCommandInputSchema>, signal?: AbortSignal): Promise<ProjectToolExecution> {
    if (signal?.aborted) return commandFailure('Command was cancelled before it started.', '', '', undefined);
    const cwd = await this.resolveInsideProject(input.cwd ?? '.', true);
    const stat = await fs.stat(cwd);
    if (!stat.isDirectory()) throw new Error(`${input.cwd ?? '.'} is not a directory.`);

    // A card's copy of the project is deleted when the card is done. Anything left running in it holds the folder, so a
    // server or a background command is refused there; the project's check starts and stops what it needs.
    if (isParallelCopy(cwd) && (launchesBackgroundProcess(input.command) || isDevServerCommand(input.command))) {
      return commandFailure(BACKGROUND_REFUSAL, '', '', undefined);
    }

    // Dev servers deliberately do not exit. Waiting for one makes the normal
    // command timeout kill it and leaves the agent turn looking frozen.
    if (isDevServerCommand(input.command)) {
      // One dev server per folder: a second one shares the first's build cache and breaks both.
      const root = await this.projectRoot();
      const running = serversServing(await listProjectServers(root), startFolder(input.command, cwd));
      if (running.length > 0) return commandFailure(secondServerRefusal(running, root), '', '', undefined);
      return this.startBackgroundServer(input.command, cwd);
    }

    const startedAt = Date.now();
    let stdout = '';
    let stderr = '';
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let cancellationRequested = false;
    let timeoutRequested = false;
    let timeout: NodeJS.Timeout | undefined;
    const child = spawn(input.command, {
      cwd,
      shell: agentShell(),
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      ...this.buildEnvironment(),
    });
    const onAbort = (): void => {
      cancellationRequested = true;
      void terminateProcessTree(child);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    // A model with a small window is shown the end of a long output, so the end is what has to survive the limit.
    const append = this.outputLimit ? appendKeepingEnd : appendLimited;
    child.stdout.on('data', (chunk: Buffer) => {
      const appended = append(stdout, chunk.toString('utf8'), MAX_COMMAND_OUTPUT);
      stdout = appended.value;
      stdoutTruncated ||= appended.truncated;
    });
    child.stderr.on('data', (chunk: Buffer) => {
      const appended = append(stderr, chunk.toString('utf8'), MAX_COMMAND_OUTPUT);
      stderr = appended.value;
      stderrTruncated ||= appended.truncated;
    });

    // 'close' waits for every process holding the output pipes to let go. A command that starts something in the
    // background (`start /b npm run dev`, `nohup ... &`) leaves that process holding them, so 'close' can be minutes
    // away or never come, and the tool call, the run and the Stop button all hang with it. Once the command itself
    // has exited, give any last output a moment to arrive and then stop waiting for the pipes.
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      let settled = false;
      const finish = (code: number | null, signalName: NodeJS.Signals | null): void => {
        if (settled) return;
        settled = true;
        child.stdout.destroy();
        child.stderr.destroy();
        resolve({ code, signal: signalName });
      };
      child.once('error', reject);
      child.once('close', finish);
      child.once('exit', (code, signalName) => {
        const grace = setTimeout(() => finish(code, signalName), OUTPUT_DRAIN_GRACE_MS);
        grace.unref();
      });
    });
    timeout = setTimeout(() => {
      timeoutRequested = true;
      void terminateProcessTree(child);
    }, input.timeout_ms ?? DEFAULT_COMMAND_TIMEOUT_MS);

    try {
      const result = await closed;
      // Some tools colour their output even into a pipe; the codes are noise to the model and to the person.
      stdout = stripVTControlCharacters(stdout);
      stderr = stripVTControlCharacters(stderr);
      const output = {
        exitCode: result.code,
        signal: result.signal,
        stdout,
        stderr,
        stdoutTruncated,
        stderrTruncated,
        durationMs: Date.now() - startedAt,
      };
      if (cancellationRequested) return commandFailure('Command was cancelled.', stdout, stderr, output);
      if (timeoutRequested) {
        return { ok: false, output: { ...output, timedOut: true, error: `Command timed out after ${input.timeout_ms ?? DEFAULT_COMMAND_TIMEOUT_MS}ms.` } };
      }
      const silent = this.outputLimit && result.code === 0 && !stdout.trim() && !stderr.trim();
      const printed = `${stdout}\n${stderr}`;
      if (hidesFailure(input.command, result.code, printed)) {
        return { ok: true, output: { ...output, hiddenFailure: true, kaiNotice: 'This FAILED, although the exit code is 0: the pipe or second command hides the real result. The output shows failing tests or errors.' } };
      }
      if (result.code !== 0 && shellNote() && WINDOWS_COMMAND_FAILURE.test(printed)) {
        return { ok: false, output: { ...output, kaiNotice: shellNote() } };
      }
      return { ok: result.code === 0, output: silent ? { ...output, note: silentCommandNote(input.command) } : output };
    } catch (error) {
      if (cancellationRequested) return commandFailure('Command was cancelled.', stdout, stderr, undefined);
      if (timeoutRequested) return commandFailure(`Command timed out after ${input.timeout_ms ?? DEFAULT_COMMAND_TIMEOUT_MS}ms.`, stdout, stderr, undefined);
      return commandFailure(error instanceof Error ? error.message : String(error), stdout, stderr, undefined);
    } finally {
      if (timeout) clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  /** A build's commands run with pushing switched off, so that a script cannot do what the command may not. */
  private buildEnvironment(): { env?: NodeJS.ProcessEnv } {
    return this.conversationId && buildGuard.rules(this.conversationId) ? { env: { ...process.env, ...pushBlockEnv() } } : {};
  }

  private async startBackgroundServer(command: string, cwd: string): Promise<ProjectToolExecution> {
    return new Promise((resolve) => {
      const child = spawn(command, {
        cwd,
        env: { ...process.env, BROWSER: 'none', FORCE_COLOR: '1', ...this.buildEnvironment().env },
        ...backgroundServerOptions(process.platform),
      });
      child.once('error', (error) => resolve(commandFailure(error.message, '', '', undefined)));
      child.once('spawn', () => {
        child.unref();
        resolve({
          ok: true,
          output: {
            background: true,
            pid: child.pid ?? null,
            command,
            cwd,
            message: 'Dev server started in the background. It will keep running after this agent turn finishes.',
          },
        });
      });
    });
  }

  /** The folder a glob's leading plain segments name, when it exists inside the listed folder; else that folder. */
  private async patternFolder(target: string, root: string, pattern: string | undefined): Promise<string> {
    const segments = (pattern ?? '').replace(/\\/g, '/').split('/').slice(0, -1);
    const plain: string[] = [];
    for (const segment of segments) {
      if (!segment || segment === '.' || segment === '..' || /[*?{}[\]]/.test(segment)) break;
      plain.push(segment);
    }
    if (plain.length === 0) return target;
    try {
      // Patterns are matched against project-relative paths, so the folder is read from the project root.
      const folder = await this.resolveInsideProject(plain.join('/'), true);
      const inside = path.relative(target, folder);
      if (inside.startsWith('..') || path.isAbsolute(inside) || !(await fs.stat(folder)).isDirectory()) return target;
      return path.relative(root, folder).split(path.sep).some((part) => IGNORED_DIRECTORIES.has(part)) ? target : folder;
    } catch {
      return target;
    }
  }

  /** The files under a folder, nearest first, and whether the limit stopped the walk before the end. */
  private async collectTextFiles(root: string, limit: number): Promise<{ files: string[]; stopped: boolean }> {
    const files: string[] = [];
    const pending = [root];
    const late: string[] = [];
    let next = 0;
    while (next < pending.length || late.length > 0) {
      const directory = next < pending.length ? pending[next++]! : late.shift()!;
      const entries = await fs.readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          if (IGNORED_DIRECTORIES.has(entry.name)) continue;
          // Everything inside a late folder is late too.
          if (LATE_DIRECTORY.test(entry.name) || directory.split(path.sep).slice(root.split(path.sep).length).some((part) => LATE_DIRECTORY.test(part))) late.push(fullPath);
          else pending.push(fullPath);
        } else if (entry.isFile()) {
          if (files.length >= limit) return { files, stopped: true };
          files.push(fullPath);
        }
      }
    }
    return { files, stopped: false };
  }

  /** The reference a path names with @name/, if any. */
  private referenceFor(requestedPath: string): { name: string; root: string; rest: string } | undefined {
    const match = /^@([A-Za-z0-9][A-Za-z0-9_.-]{0,39})(?:[\\/](.*))?$/.exec(requestedPath.trim());
    if (!match) return undefined;
    const reference = this.referenceRoots.find((item) => item.name.toLowerCase() === match[1]!.toLowerCase());
    return reference ? { ...reference, rest: match[2] ?? '' } : undefined;
  }

  /** A path to read: inside a reference for @name/…, else inside the project. `prefix` puts @name/ back on results. */
  private async resolveForRead(requestedPath: string): Promise<{ target: string; base: string; prefix: string }> {
    const reference = this.referenceFor(requestedPath);
    if (!reference) return { target: await this.resolveInsideProject(requestedPath, true), base: await this.projectRoot(), prefix: '' };
    const base = await fs.realpath(reference.root);
    const candidate = path.resolve(base, reference.rest || '.');
    const resolved = await fs.realpath(candidate);
    const relative = path.relative(base, resolved);
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(`Path escapes the reference @${reference.name}: ${requestedPath}.`);
    return { target: resolved, base, prefix: `@${reference.name}/` };
  }

  private async resolveInsideProject(requestedPath: string, mustExist: boolean): Promise<string> {
    const named = this.referenceFor(requestedPath);
    if (named) throw new Error(`@${named.name} is a reference: it can be read with read_file, search_files and list_files, but not changed. Make the change in the project instead.`);
    const root = await this.projectRoot();
    const candidate = path.resolve(root, requestedPath);
    assertInside(root, candidate, requestedPath);

    if (mustExist) {
      const resolved = await fs.realpath(candidate);
      assertInside(root, resolved, requestedPath);
      return resolved;
    }

    let existingParent = path.dirname(candidate);
    while (true) {
      try {
        const resolvedParent = await fs.realpath(existingParent);
        assertInside(root, resolvedParent, requestedPath);
        break;
      } catch (error) {
        if (!isMissingPathError(error)) throw error;
        const next = path.dirname(existingParent);
        if (next === existingParent) throw new Error(`No existing parent directory was found for ${requestedPath}.`);
        existingParent = next;
      }
    }
    return candidate;
  }

  private projectRoot(): Promise<string> {
    this.resolvedRoot ??= fs.realpath(this.root).then(async (root) => {
      const stat = await fs.stat(root);
      if (!stat.isDirectory()) throw new Error('The active project is not a directory.');
      return root;
    });
    return this.resolvedRoot;
  }
}

function assertInside(root: string, candidate: string, requestedPath: string): void {
  const relative = path.relative(root, candidate);
  if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) return;
  throw new Error(`Path escapes the active project: ${requestedPath}.`);
}

export async function terminateProcessTree(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      const timer = setTimeout(resolve, 2_000);
      timer.unref();
      const finish = (): void => {
        clearTimeout(timer);
        resolve();
      };
      killer.once('close', finish);
      killer.once('error', finish);
    });
    return;
  }

  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
  const timer = setTimeout(() => {
    if (!child.pid || child.exitCode !== null) return;
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }, 1_000);
  timer.unref();
}

function appendKeepingEnd(current: string, appended: string, limit: number): { value: string; truncated: boolean } {
  const joined = current + appended;
  return joined.length <= limit ? { value: joined, truncated: false } : { value: joined.slice(-limit), truncated: true };
}

function appendLimited(current: string, appended: string, limit: number): { value: string; truncated: boolean } {
  if (current.length >= limit) return { value: current, truncated: Boolean(appended) };
  const remaining = limit - current.length;
  if (appended.length <= remaining) return { value: current + appended, truncated: false };
  return { value: current + appended.slice(0, remaining), truncated: true };
}

function commandFailure(
  message: string,
  stdout: string,
  stderr: string,
  output: Record<string, unknown> | undefined,
): ProjectToolExecution {
  return {
    ok: false,
    output: {
      ...(output ?? { stdout, stderr }),
      error: message,
    },
  };
}

/**
 * How a dev server the agent starts for itself is spawned.
 *
 * Detaching is what lets the server outlive KAI on Unix, and on Windows it does the opposite of what it looks like:
 * a detached child is given a console of its own, and `CREATE_NO_WINDOW` — what `windowsHide` sets — is ignored
 * while `DETACHED_PROCESS` is set. So `detached: true` with `windowsHide: true` opened a bare `C:\WINDOWS\System32`
 * console with the server's own output in it, and the agent's work nowhere. On Windows the server is left in KAI's
 * process tree instead, which KAI already ends on quit.
 */
export function backgroundServerOptions(
  platform: NodeJS.Platform,
): Pick<SpawnOptions, 'shell' | 'windowsHide' | 'detached' | 'stdio'> {
  return { shell: agentShell(platform), windowsHide: true, detached: platform !== 'win32', stdio: 'ignore' };
}

/**
 * The shell an agent-issued command actually runs in.
 *
 * `spawn(..., { shell: true })` takes the platform default, which on Windows is `cmd.exe` — a different shell
 * from the one KAI's own in-app terminal offers by default (Git Bash, see `terminal.ts`) and from the POSIX
 * shell every other platform already gets. An agent writes commands in the shape almost all of them are
 * trained on, which is Unix-style, and then hits cmd.exe quirks it had no reason to expect. Node runs a shell
 * given as a path the same way regardless of what the path is — `<shell> -c "<command>"` — which is exactly
 * what Git Bash wants, so pointing it there instead of at `true` is a drop-in change, not a new code path.
 * Falls back to the platform default when Git Bash is not installed, so a command still runs either way.
 *
 * Takes the platform rather than reading `process.platform` directly so `backgroundServerOptions`, which is
 * already written to be tested against a platform other than the one the tests actually run on, stays that way.
 */
/** What a Windows command leaves behind when it is run in Git Bash. */
const WINDOWS_COMMAND_FAILURE = /FINDSTR:|\btype: [^\n]+: not found|\b(?:findstr|dir|copy|del): [^\n]*(?:command not found|No such file or directory)|is not recognized as an internal or external command/i;
const SAME_TEXT = 'old_text and new_text are identical, so nothing would change. Read the lines again and write what should be different.';
const REPAIRED_EDIT = 'The text you sent had extra backslashes, so it was matched and written without them. Check the changed lines.';

/** What a model needs to know about the shell its commands run in. Nothing on systems where the usual shell is used. */
export function shellNote(platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return '';
  return findGitBash()
    ? 'This is Windows, but the shell is Git Bash: use Unix commands (grep, cat, sed, tail) and forward slashes in paths. Windows commands such as type, findstr and dir /s do not work. You are already in the project folder.'
    : 'The shell is the Windows command prompt (cmd.exe): use Windows commands.';
}

function agentShell(platform: NodeJS.Platform = process.platform): string | true {
  if (platform !== 'win32') return true;
  return findGitBash() ?? true;
}

function isMissingPathError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR'));
}

/** A path glob: `**` crosses folders, `*` and `?` stay inside one, and a pattern with no slash matches at any depth. */
export function globToRegExp(glob: string): RegExp {
  const normalized = glob.replace(/\\/g, '/').replace(/^\.\//, '');
  let source = '';
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index]!;
    if (char === '*') {
      if (normalized[index + 1] === '*') {
        index += 1;
        if (normalized[index + 1] === '/') {
          index += 1;
          source += '(?:.*/)?';
        } else {
          source += '.*';
        }
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${normalized.includes('/') ? '' : '(?:.*/)?'}${source}$`, 'i');
}

function looksBinary(content: string): boolean {
  return content.slice(0, 4_096).includes('\u0000');
}

function withPlainNewlines(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

function countOccurrences(content: string, needle: string): number {
  let count = 0;
  let index = 0;
  while (true) {
    const found = content.indexOf(needle, index);
    if (found < 0) return count;
    count += 1;
    index = found + needle.length;
  }
}

function isTestFilePath(file: string): boolean {
  return /(?:^|[/\\])(?:__tests__|tests?|specs?)(?:[/\\]|$)|[._-](?:test|spec)\.[cm]?[jt]sx?$|(?:^|[/\\])test_[^/\\]+\.py$|_test\.(?:py|go|rb)$/i.test(file);
}

function relatedTestScore(file: string, basename: string): number {
  const candidate = path.posix.basename(file).toLowerCase().replace(/\.[^.]+$/, '').replace(/[._-](?:test|spec)$/, '');
  if (candidate === basename) return 10;
  if (candidate.includes(basename) || basename.includes(candidate)) return 5;
  const stem = basename.replace(/\.(?:test|spec)$/, '');
  return stem && candidate.includes(stem) ? 3 : 0;
}

function normalizeRelative(filePath: string): string {
  return filePath.split(path.sep).join('/');
}

function toolFailure(message: string): ProjectToolExecution {
  return { ok: false, output: { error: message } };
}

/** A small model reads an empty answer as a failed attempt and tries one variation after another. */
function silentCommandNote(command: string): string {
  const diff = /\bgit\s+diff\b/.test(command)
    ? ' git diff on its own shows only changes that are not committed. To see committed changes, name two commits, for example: git diff <older-commit> HEAD -- <file>.'
    : '';
  return `The command succeeded and printed nothing. That is its answer; running it again, or a slight variation, will print nothing too.${diff}`;
}

/** What a search did not look at, said with the result so that no matches is never mistaken for not there. */
function searchNotice(stopped: boolean, skipped: readonly string[]): { kaiNotice?: string } {
  const notes = [
    stopped ? `Only the first ${MAX_SEARCH_FILES} files were searched. Give a folder as path to search inside it.` : '',
    skipped.length ? `Too large to search, so not looked at: ${skipped.slice(0, 5).join(', ')}${skipped.length > 5 ? ` and ${skipped.length - 5} more` : ''}.` : '',
  ].filter(Boolean);
  return notes.length ? { kaiNotice: notes.join(' ') } : {};
}
