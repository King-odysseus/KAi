import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { listProjectFiles } from './repo-map';

const MAX_FILES = 1_500;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_AVERAGE_LINE_LENGTH = 1_000;
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.java', '.kt', '.kts', '.cs', '.swift', '.php', '.rb', '.c', '.h', '.cpp', '.hpp', '.cc']);
const IGNORED_DIRECTORIES = new Set(['.git', '.hg', '.svn', '.next', '.venv', '__pycache__', 'build', 'coverage', 'dist', 'node_modules', 'out', 'release', 'target', 'vendor']);

export interface SymbolMatch { path: string; line: number; kind: 'definition' | 'use'; text: string }
export interface SymbolResult { name: string; matches: SymbolMatch[]; truncated: boolean; notice?: string }

const patterns = [
  /\b(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|const|let|var)\s+NAME\b/,
  /\b(?:async\s+)?def\s+NAME\b/, /\b(?:class|module)\s+NAME\b/,
  /\bfunc\s+(?:\([^)]*\)\s*)?NAME\b/, /\btype\s+NAME\b/,
  /\b(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:fn|struct|enum|trait|type|const|static)\s+NAME\b/,
  /\b(?:class|interface|enum|record|struct|object|protocol|fun|val|var)\s+NAME\b/,
  /\bfunction\s+NAME\b/, /\b(?:const|let|var)\s+NAME\s*(?:=|:)/,
  /(?:^|\s)NAME\s*=\s*(?:async\s*)?(?:function|\([^)]*\)\s*=>|[\w$]+\s*=>)/,
  /^\s*(?:export\s+)?NAME\s*=(?![=>])/,
  // A method: the name starts the line or follows only modifiers, and its brackets balance before the body opens.
  /^\s*(?:(?:public|private|protected|static|final|override|open|internal|virtual|abstract|async|get|set)\s+|\*\s*)*NAME\s*(?:<[^()]*>)?\((?:[^;{}()]|\([^()]*\)|\{[^{}]*\})*\)\s*(?::\s*[\w?<>\[\]., |]+?\s*)?\{/,
  // A typed method, as in Java, C# and C: a type, then the name. Words that start a statement are not types.
  /^\s*(?:(?:public|private|protected|static|final|override|internal|virtual|abstract|async|synchronized|inline|extern)\s+)*(?!(?:if|else|while|for|switch|return|await|new|throw|yield|case|do|catch)\b)[A-Za-z_][\w<>?\[\].,]*[\s*&]+NAME\s*\((?:[^;{}()]|\([^()]*\))*\)\s*(?:throws\s+[\w., ]+)?\{/,
];
/** Lines that only bring a name in or send it on; they never define it. */
const IMPORT_LINE = /^\s*(?:import\b|export\s+(?:type\s+)?[{*]|from\s+\S+\s+import\b|use\s)/;

function definitionMatcher(name: string): RegExp[] {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return patterns.map((pattern) => new RegExp(pattern.source.replaceAll('NAME', escaped)));
}
function validName(name: string): boolean { return /^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u.test(name); }
function ignored(file: string): boolean { return file.split(/[\\/]/).some((part) => IGNORED_DIRECTORIES.has(part)); }
function isTest(file: string): boolean { return /(^|[\/])(?:test|tests|__tests__|spec|specs)([\/]|$)|(?:\.test|\.spec)\.[^.]+$/i.test(file); }
function within(root: string, target: string): boolean { const relative = path.relative(root, target); return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)); }

export async function findDefinitions(root: string, name: string, options: { path?: string; limit?: number; signal?: AbortSignal } = {}): Promise<SymbolResult> {
  return search(root, name, options, true);
}
export async function findUsages(root: string, name: string, options: { path?: string; limit?: number; signal?: AbortSignal } = {}): Promise<SymbolResult> {
  return search(root, name, options, false);
}

async function search(root: string, name: string, options: { path?: string; limit?: number; signal?: AbortSignal }, definitionsOnly: boolean): Promise<SymbolResult> {
  if (!validName(name)) return { name, matches: [], truncated: false, notice: 'The name must be a valid identifier.' };
  const resolvedRoot = await fs.realpath(path.resolve(root));
  const requested = options.path ? path.resolve(resolvedRoot, options.path) : undefined;
  if (requested && !within(resolvedRoot, requested)) return { name, matches: [], truncated: false, notice: 'The requested path is outside the project.' };
  const identifier = new RegExp(`(?<![\\p{ID_Continue}$])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{ID_Continue}$])`, 'gu');
  const declarationPatterns = definitionMatcher(name);
  const files = (await listProjectFiles(resolvedRoot)).filter((file) => !ignored(file) && SOURCE_EXTENSIONS.has(path.extname(file).toLowerCase())).sort((a, b) => Number(isTest(a)) - Number(isTest(b)) || a.localeCompare(b)).slice(0, MAX_FILES);
  const matches: SymbolMatch[] = [];
  const skipped: string[] = [];
  let considered = 0;
  for (const file of files) {
    if (options.signal?.aborted) return { name, matches, truncated: true, notice: 'Search was cancelled.' };
    const target = path.resolve(resolvedRoot, file);
    if (requested && target !== requested && !target.startsWith(`${requested}${path.sep}`)) continue;
    if (!within(resolvedRoot, target)) continue;
    let source: string;
    try {
      const real = await fs.realpath(target);
      if (!within(resolvedRoot, real)) continue;
      const stat = await fs.stat(real);
      if (!stat.isFile()) continue;
      if (stat.size > MAX_FILE_BYTES) { skipped.push(file); continue; }
      source = await fs.readFile(real, 'utf8');
    } catch { continue; }
    const lines = source.split(/\r?\n/);
    if (source.length / Math.max(1, lines.length) > MAX_AVERAGE_LINE_LENGTH) { skipped.push(file); continue; }
    considered++;
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      const defIndices: number[] = [];
      for (const pattern of IMPORT_LINE.test(line) ? [] : declarationPatterns) {
        const found = pattern.exec(line);
        if (found) { defIndices.push(found.index + found[0].indexOf(name)); }
      }
      if (defIndices.length) {
        if (definitionsOnly) matches.push({ path: file, line: index + 1, kind: 'definition', text: line.trim().slice(0, 300) });
        identifier.lastIndex = 0;
        let occurrence: RegExpExecArray | null;
        while ((occurrence = identifier.exec(line))) {
          if (defIndices.includes(occurrence.index)) continue;
          if (!definitionsOnly) matches.push({ path: file, line: index + 1, kind: 'use', text: line.trim().slice(0, 300) });
        }
      } else if (!definitionsOnly) {
        identifier.lastIndex = 0;
        if (identifier.test(line)) matches.push({ path: file, line: index + 1, kind: 'use', text: line.trim().slice(0, 300) });
      }
    }
  }
  const limit = Math.max(1, Math.min(10_000, options.limit ?? 200));
  const truncated = matches.length > limit || files.length >= MAX_FILES || skipped.length > 0;
  const shown = matches.slice(0, limit);
  const noticeParts = [];
  if (shown.length === 0) noticeParts.push(`No ${definitionsOnly ? 'definitions' : 'uses'} of ${name} found; searched ${considered} project source files${requested ? ` under ${path.relative(resolvedRoot, requested) || '.'}` : ''}.`);
  if (skipped.length) noticeParts.push(`Skipped files over 4 MB or with very long lines: ${skipped.join(', ')}.`);
  if (matches.length > limit) noticeParts.push(`Showing ${limit} of ${matches.length} matches.`);
  return { name, matches: shown, truncated, ...(noticeParts.length ? { notice: noticeParts.join(' ') } : {}) };
}
