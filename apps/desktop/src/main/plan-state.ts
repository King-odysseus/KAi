/** Words models use for the three plan states. Unknown words remain for schema validation to reject. */
export function planStateWord(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const word = value.trim().toLowerCase().replace(/[-_\s]+/g, '');
  if (['inprogress', 'doing', 'started', 'current'].includes(word)) return 'active';
  if (['done', 'complete', 'completed', 'finished'].includes(word)) return 'done';
  if (['todo', 'notstarted', 'open', 'queued'].includes(word)) return 'pending';
  return word;
}
