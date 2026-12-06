export function rawArgumentsText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value !== null && typeof value === 'object') return JSON.stringify(value);
  return '';
}

export function describeArguments(value: unknown): { type: string; length: number; empty: boolean } {
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  const text = rawArgumentsText(value);
  return { type, length: text.length, empty: text.trim().length === 0 };
}

export function argumentsForHistory(argumentsText: string): string {
  return argumentsText.trim() ? argumentsText : '{}';
}
