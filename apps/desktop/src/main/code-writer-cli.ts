import { randomUUID } from 'node:crypto';
import type { AgentId, AgentRunRequest } from '@kai/contracts';
import type { DesktopAgentRuntime, AgentExecutionResult } from './agent-runtime';
import { helperProgressReporter } from './direct-provider-runtime';

/**
 * Runs a command-line agent as the code writer: its own sign-in, editing files, in the project folder. It starts a
 * session of its own, and it may not publish: a writer's work is checked before anyone ships it.
 */
export async function runCliWriter(
  agents: Pick<DesktopAgentRuntime, 'run' | 'cancel'>,
  input: { conversationId: string; projectRoot: string; prompt: string; agent: AgentId; model?: string; permissionRules?: AgentRunRequest['permissionRules']; signal: AbortSignal; onProgress(text: string): void },
): Promise<AgentExecutionResult> {
  const request: AgentRunRequest = {
    conversationId: `sub_${input.conversationId}_${randomUUID()}`,
    prompt: input.prompt.slice(0, 100_000),
    agent: input.agent,
    execution: 'cli',
    route: 'direct',
    autonomy: 'autoEdit',
    askBeforePublish: true,
    ...(input.permissionRules ? { permissionRules: input.permissionRules } : {}),
  };
  let finished = false;
  const stop = (): void => { if (!finished && !agents.cancel(request.conversationId)) setTimeout(stop, 100); };
  if (input.signal.aborted) throw new Error('Stopped before it started.');
  input.signal.addEventListener('abort', stop, { once: true });
  try {
    return await agents.run(request, input.projectRoot, undefined, helperProgressReporter(input.onProgress), undefined, input.model);
  } finally {
    finished = true;
    input.signal.removeEventListener('abort', stop);
  }
}
