export interface SalvagedCall {
  name: string;
  arguments: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Recover only explicitly wrapped calls to tools offered to the model. */
export function salvageToolCallsFromText(text: string, knownToolNames: ReadonlySet<string>): SalvagedCall[] {
  const calls: SalvagedCall[] = [];
  // Alternatives give wrappers precedence while a single scan retains document order.
  const blocks = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>|<function=([^\s<>]+)>\s*([\s\S]*?)\s*<\/function>|```(?:json|tool_code)[ \t]*\r?\n([\s\S]*?)```/g;
  for (const match of text.matchAll(blocks)) {
    try {
      const value: unknown = JSON.parse(match[1] ?? match[3] ?? match[4]);
      if (!isObject(value)) continue;
      const name = match[2] ?? value.name;
      const args = match[2] !== undefined
        ? value
        : isObject(value.arguments) ? value.arguments : value.parameters;
      if (typeof name !== 'string' || !knownToolNames.has(name) || !isObject(args)) continue;
      calls.push({ name, arguments: JSON.stringify(args) });
    } catch {
      // Malformed or partial blocks are ordinary text, never executable calls.
    }
  }
  return calls;
}
