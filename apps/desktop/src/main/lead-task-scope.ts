export interface LeadTaskScope {
  files: string[];
  checks: string[];
  checkCommand?: string;
}

const HEADING_RE = /^#{1,4}\s+(.+?)\s*$/;
const BULLET_RE = /^[-*]\s+(.*)$/;
const NO_CHECK_RE = /no (?:real )?check|not available/i;

function stripBackticks(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('`') && trimmed.endsWith('`')) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Lines belonging to the first heading whose name matches one of `names`
 * (case-insensitive). The section runs until the next heading line or the end.
 */
function sectionLines(lines: string[], names: string[]): string[] | null {
  const wanted = names.map((name) => name.toLowerCase());
  const headings: number[] = [];
  lines.forEach((line, index) => {
    if (HEADING_RE.test(line)) headings.push(index);
  });
  for (const index of headings) {
    const match = HEADING_RE.exec(lines[index]);
    if (!match) continue;
    if (!wanted.includes(match[1].toLowerCase())) continue;
    const end =
      headings.find((other) => other > index) ?? lines.length;
    return lines.slice(index + 1, end);
  }
  return null;
}

function bulletItems(lines: string[]): string[] {
  const items: string[] = [];
  for (const line of lines) {
    const match = BULLET_RE.exec(line.trim());
    if (!match) continue;
    const item = stripBackticks(match[1]);
    if (item) items.push(item);
  }
  return items;
}

function checkCommand(lines: string[]): string | undefined {
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('```')) continue;
    const withoutBullet = trimmed.startsWith('- ') ? trimmed.slice(2) : trimmed;
    const command = stripBackticks(withoutBullet);
    if (!command || NO_CHECK_RE.test(command)) return undefined;
    return command;
  }
  return undefined;
}

export function leadTaskScope(task: string): LeadTaskScope | null {
  const lines = task.split(/\r?\n/);
  const filesSection = sectionLines(lines, ['Files']);
  const checksSection = sectionLines(lines, [
    'Done checks',
    'Acceptance checks',
    'Acceptance criteria',
  ]);
  const commandSection = sectionLines(lines, ['Check command', 'Check commands']);
  if (!filesSection && !checksSection && !commandSection) return null;
  const scope: LeadTaskScope = {
    files: filesSection ? bulletItems(filesSection) : [],
    checks: checksSection ? bulletItems(checksSection) : [],
  };
  const command = commandSection ? checkCommand(commandSection) : undefined;
  if (command !== undefined) scope.checkCommand = command;
  return scope;
}