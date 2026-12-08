/**
 * Who a request was written for, from the header the Architect split gives it: "[Architect · deepseek-v4-pro]" becomes
 * "Architect · deepseek-v4-pro", and a step header keeps only the role and model. Undefined for an ordinary message,
 * so the caller can fall back to plain "KAI".
 */
export function speakerOf(requestText: string | undefined): string | undefined {
  const match = /^\s*\[(Architect|Implementer|Worker|Reviewer)\s*(?:·\s*([^\]·]+?))?\s*(?:·[^\]]*)?\]/.exec(requestText ?? '');
  if (!match) return undefined;
  return match[2] ? `${match[1]} · ${match[2].trim()}` : match[1];
}
