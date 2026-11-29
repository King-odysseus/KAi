import type { AgentId, AgentRunRequest, ConversationRecord } from '@kai/contracts';

/** The model a conversation is being run on. */
export type RunTarget = Pick<AgentRunRequest, 'agent' | 'execution' | 'route' | 'apiConnection' | 'model'>;

/**
 * Who summarises a long conversation: the model that is about to read the summary. A chat running on your own
 * hardware must never have its history sent to the provider in Settings just to be shortened.
 */
export function compactionTarget(conversation: Pick<ConversationRecord, 'activeAgent' | 'execution' | 'route'>, defaultAgent: AgentId, via?: RunTarget): RunTarget {
  const execution = via?.execution ?? conversation.execution ?? 'cli';
  return {
    agent: via?.agent ?? conversation.activeAgent ?? defaultAgent,
    execution,
    route: via?.route ?? conversation.route ?? 'direct',
    ...(execution === 'api' && via?.apiConnection ? { apiConnection: via.apiConnection } : {}),
    ...(via?.model ? { model: via.model } : {}),
  };
}
