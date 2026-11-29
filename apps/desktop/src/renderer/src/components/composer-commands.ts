import type { TaskIntent } from './personas';

export type ComposerCommand = { kind: 'task'; intent: TaskIntent; planAccess?: true } | { kind: 'view'; view: 'build' | 'crew' | 'git' };

const commands: Record<string, ComposerCommand> = {
  plan: { kind: 'task', intent: 'plan', planAccess: true },
  review: { kind: 'task', intent: 'review' },
  test: { kind: 'task', intent: 'test' },
  audit: { kind: 'task', intent: 'audit' },
  fix: { kind: 'task', intent: 'build' },
  learn: { kind: 'task', intent: 'learn' },
  'compare-design': { kind: 'task', intent: 'equalizer' },
  build: { kind: 'view', view: 'build' },
  crew: { kind: 'view', view: 'crew' },
  commit: { kind: 'view', view: 'git' },
};

export function parseComposerCommand(text: string): { command: ComposerCommand; text: string } | null {
  const match = /^\/(plan|review|test|audit|fix|learn|compare-design|build|crew|commit)(?=\s|$)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  const command = commands[match[1]!.toLowerCase()];
  return command ? { command, text: match[2] ?? '' } : null;
}

export function soundsLikeBigJob(text: string): boolean {
  const trimmed = text.trim();
  return /^(?:build|create|make)\b/i.test(trimmed)
    && !/\?\s*$/.test(trimmed)
    && /\b(?:app|website|feature|system)\b/i.test(trimmed);
}
