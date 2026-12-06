import { isPrivateFile } from './build-safety';

/**
 * Commands that only read the project or run its own checks. At the access levels that ask before every command, these
 * go ahead without a question: asking about `grep` as if it were `rm` is what makes the person say yes to everything.
 * Anything not recognised, or anything that writes, redirects, reaches outside the project or chains in something
 * unknown, is not safe here and is asked about as before.
 */

const READ_COMMANDS = new Set(['pwd', 'ls', 'dir', 'cat', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'rg', 'echo', 'diff', 'sort', 'uniq', 'which', 'stat', 'file']);
const GIT_READ = new Set(['status', 'diff', 'log', 'show', 'rev-parse', 'ls-files', 'blame', 'shortlog', 'describe', 'ls-tree', 'cat-file']);
const FIND_WRITES = /^-(?:delete|exec|execdir|ok|okdir|fprint\w*|fls)$/;
const CHECK_SCRIPT = /^(?:type-?check|lint|test|check|build|tsc|vitest|test:[\w:-]+|lint:[\w:-]+|check:[\w:-]+|typecheck:[\w:-]+)$/;
const RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);

/** True when every part of the command only reads, or runs the project's own typecheck, lint, test or build. */
export function isSafeCommand(command: string): boolean {
  const text = command.trim().replace(/\s2>&1(?=\s|$|;|\|)/g, '');
  if (!text || text.length > 1_000) return false;
  // Writes, substitutions, line breaks and background jobs are never safe here.
  if (/[<>`\r\n]|\$\(|\$\{|(?<![&])&(?![&])/.test(text)) return false;
  if ((text.match(/"/g)?.length ?? 0) % 2 !== 0 || (text.match(/'/g)?.length ?? 0) % 2 !== 0) return false;
  const parts = text.split(/&&|\|\||;|\|/).map((part) => part.trim());
  return parts.length > 0 && parts.every((part) => part !== '' && safePart(part));
}

function words(part: string): string[] {
  return (part.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((word) => word.replace(/^(["'])(.*)\1$/, '$2'));
}

/** A path argument that leaves the project, or names a file that may hold keys. */
function reaches(argument: string): boolean {
  if (/^-/.test(argument)) return false;
  return /^(?:[\\/~]|[A-Za-z]:)/.test(argument) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(argument) || isPrivateFile(argument);
}

function safePart(part: string): boolean {
  const [head, ...rest] = words(part);
  if (!head) return false;
  // Setting a variable in front of a command, or calling a script by path, is not a command this knows.
  if (/[=\\/]/.test(head)) return false;
  // Whichever folder a build moves to is a project folder; leaving the project is caught as a path.
  if (head === 'cd') return rest.length <= 1 && rest.every((argument) => !reaches(argument));
  if (head === 'find') return !rest.some((argument) => FIND_WRITES.test(argument)) && !rest.some(reaches);
  if (READ_COMMANDS.has(head)) return head === 'echo' || !rest.some(reaches);
  if (head === 'git') {
    const sub = rest.find((argument) => !argument.startsWith('-'));
    if (!sub || rest[0]?.startsWith('-') && rest[0] !== '--no-pager') return false;
    if (sub === 'branch') return rest.slice(1).every((argument) => /^(?:-a|-r|-v|-vv|--list|--all|--remotes|--show-current)$/.test(argument));
    return GIT_READ.has(sub) && !rest.some((argument) => /^--(?:output|ext-diff|textconv)/.test(argument)) && !rest.some(reaches);
  }
  if (RUNNERS.has(head)) {
    const [verb, script, ...tail] = rest;
    if (verb === 'test' || verb === 't') return !tail.length && script === undefined;
    if (verb === 'run' || verb === 'run-script') return script !== undefined && CHECK_SCRIPT.test(script) && !tail.some(reaches);
    return false;
  }
  if (head === 'npx') {
    const [tool, ...tail] = rest;
    if (tool === 'tsc') return tail.includes('--noEmit') && !tail.some(reaches);
    if (tool === 'vitest') return tail[0] === 'run' && !tail.some(reaches);
    if (tool === 'eslint') return !tail.includes('--fix') && !tail.some(reaches);
    if (tool === 'jest') return !tail.some(reaches) && !tail.includes('-u') && !tail.includes('--updateSnapshot');
    return false;
  }
  return false;
}
