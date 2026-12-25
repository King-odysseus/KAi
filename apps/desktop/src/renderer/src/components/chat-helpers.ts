/** True when the reader is far enough from the newest message to be offered a way back. */
export function isAwayFromBottom(metrics: { scrollHeight: number; scrollTop: number; clientHeight: number }, threshold = 240): boolean {
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight > threshold;
}

/** A long notice split into the sentence shown and the rest behind "more". */
export function noticeHead(text: string, limit = 160): { head: string; rest: string } {
  if (text.length <= limit) return { head: text, rest: '' };
  const window = text.slice(0, limit);
  const end = /^.{40,}?(?:\.(?= )|;|(?= — ))/.exec(window)?.[0];
  const space = window.lastIndexOf(' ');
  const head = (end ?? window.slice(0, space > 0 ? space : limit)).trimEnd();
  return { head, rest: text.slice(head.length).trim() };
}
