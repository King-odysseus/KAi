/**
 * Which key sends a composer message and which starts a new line (U8). Enter sends by default, as before; some people
 * write long prompts and want Enter to break the line, so Ctrl+Enter or Shift+Enter can send instead.
 */
export type SendKey = 'enter' | 'ctrl-enter' | 'shift-enter';

export const SEND_KEY_CHOICES: ReadonlyArray<{ value: SendKey; label: string; newline: string }> = [
  { value: 'enter', label: 'Enter sends', newline: 'Shift+Enter for a new line' },
  { value: 'ctrl-enter', label: 'Ctrl+Enter sends', newline: 'Enter for a new line' },
  { value: 'shift-enter', label: 'Shift+Enter sends', newline: 'Enter for a new line' },
];

/**
 * The window's chosen key. App sets it from settings, so every message box (Workspace, Crew, Learn, Studio) follows the
 * one choice without each being handed the settings.
 */
let chosen: SendKey = 'enter';
export function setSendKey(key: SendKey | undefined): void { chosen = key ?? 'enter'; }
export function currentSendKey(): SendKey { return chosen; }

/** The footer hint, as in "Enter to send · Shift+Enter for a new line". */
export function enterHint(verb = 'send', key: SendKey = chosen): string {
  const choice = SEND_KEY_CHOICES.find((item) => item.value === key) ?? SEND_KEY_CHOICES[0]!;
  return `${choice.label.replace(' sends', '')} to ${verb} · ${choice.newline}`;
}

export interface EnterKeyEvent {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

/**
 * What an Enter press does. "steer" sends into a running turn now (Alt+Enter, or Ctrl+Enter when Ctrl is not the send
 * key); "newline" lets the box add a line; null means the key is not Enter at all.
 */
export function enterAction(event: EnterKeyEvent & { nativeEvent?: { isComposing?: boolean } }, sendKey: SendKey = chosen, running = false): 'send' | 'steer' | 'newline' | null {
  // A key that confirms an input method's word neither sends nor adds a line.
  if (event.key !== 'Enter' || event.nativeEvent?.isComposing) return null;
  const command = event.ctrlKey || event.metaKey;
  if (running && (event.altKey || (command && sendKey !== 'ctrl-enter'))) return 'steer';
  if (sendKey === 'enter') return event.shiftKey ? 'newline' : 'send';
  if (sendKey === 'ctrl-enter') return command ? 'send' : 'newline';
  return event.shiftKey && !command ? 'send' : 'newline';
}
