import type { SymbolResult } from './code-symbols';

const STOP = new Set(`about after again against all also an and any are as at back because been before being below between both but can could did do does doing down during each few for from further had has have having he her here hers herself him himself his how i if in into is it its itself just more most my myself no nor not of off on once only or other our ours ourselves out over own same she should so some such than that the their theirs them themselves then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your yours yourself yourselves task change build code file files project test tests function functioned use using add update remove make implement fix create read write get set run work ensure support return import export default class interface type const let var async await new this super true false null undefined nan inf yield from as self none pass def lambda public private protected static final void int string boolean number object array promise console window document math json date regexp map set symbol error process require module exports` .split(/\s+/));

/** A trailing ".word" is a file only when the word is a known file extension, so Foo.bar still reads as two names. */
const EXT = 'tsx?|jsx?|mjs|cjs|json|jsonc|css|scss|html|mdx?|ya?ml|toml|py|rs|go|java|kt|sh|ps1|sql|vue|svelte|txt';
const FILE_EXTENSION = new RegExp(`\\.(?:${EXT})$`, 'i');

function usable(name: string): boolean {
  return /^[A-Za-z_$][\w$]*$/.test(name) && !STOP.has(name.toLowerCase());
}

/** Names a worker can look up in the project source. */
export function taskSymbolNames(title: string, instructions: string): string[] {
  const text = `${title}\n${instructions}`;
  const found: string[] = [];
  const add = (value: string) => {
    const name = value.split('.').at(-1)!;
    if (usable(name) && !found.includes(name)) found.push(name);
  };
  for (const match of text.matchAll(/`([^`]+)`/g)) {
    const value = match[1]!.trim();
    if (/[\\/]/.test(value) || FILE_EXTENSION.test(value)) continue;
    for (const part of value.split('.')) add(part);
  }
  for (const match of text.matchAll(/\b[A-Za-z_$][\w$]*\(/g)) add(match[0]!.slice(0, -1));
  const prose = text.replace(/(?:[A-Za-z0-9_.-]*[\\/])+[A-Za-z0-9_.-]+|\b[A-Za-z0-9_-]+\.(?:tsx?|jsx?|mjs|cjs|json|jsonc|css|scss|html|mdx?|ya?ml|toml|py|rs|go|java|kt|sh|ps1|sql|vue|svelte|txt)\b/g, ' ');
  for (const match of prose.matchAll(/\b[A-Za-z_$][\w$]*\b/g)) {
    const name = match[0]!;
    if (name.length >= 4 && (/[a-z][A-Z]/.test(name) || name.includes('_'))) add(name);
  }
  return found.slice(0, 8);
}

/** Turns definition matches into short, direct prompt context. */
export function renderTaskSymbols(results: readonly Pick<SymbolResult, 'matches'>[]): string {
  const lines = results.flatMap(({ matches }) => matches.map((match) => `${match.path}:${match.line}: ${match.text.trim().slice(0, 140)}`)).slice(0, 12);
  return lines.length ? `Where the names in this task are defined (path:line):\n${lines.join('\n')}` : '';
}
