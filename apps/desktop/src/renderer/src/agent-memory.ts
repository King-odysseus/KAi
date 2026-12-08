import { agentIdSchema, executionModeSchema, routeModeSchema, type AgentId, type ConversationRecord, type ExecutionMode, type RouteMode } from '@kai/contracts';

const AGENT_KEY = 'kai.lastAgent';
const ROUTE_KEY = 'kai.lastRoute';
const EXECUTION_KEY = 'kai.lastExecution';
function scoped(key: string, windowId?: number): string { return windowId === undefined ? key : `${key}:window:${windowId}`; }

export interface AgentChoice {
  agent: AgentId;
  route: RouteMode;
  execution: ExecutionMode;
}

/**
 * The window's own value, or the last one saved by any window. A window opened anew has no entries of its own yet,
 * and it should still start with the agent, mode and route the person was just using rather than the app defaults.
 */
function readWithFallback(storage: Pick<Storage, 'getItem'> | null, key: string, windowId?: number): string | null {
  try {
    if (windowId !== undefined) {
      const scopedValue = storage?.getItem(scoped(key, windowId));
      if (scopedValue) return scopedValue;
    }
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** The composer agent, execution mode, and route picked last, or null when nothing valid was saved. */
export function rememberedAgentChoice(storage: Pick<Storage, 'getItem'> | null = safeStorage(), windowId?: number): AgentChoice | null {
  try {
    const agent = agentIdSchema.safeParse(readWithFallback(storage, AGENT_KEY, windowId));
    if (!agent.success) return null;
    const route = routeModeSchema.safeParse(readWithFallback(storage, ROUTE_KEY, windowId));
    const execution = executionModeSchema.safeParse(readWithFallback(storage, EXECUTION_KEY, windowId));
    return { agent: agent.data, route: route.success ? route.data : 'direct', execution: execution.success ? execution.data : 'cli' };
  } catch {
    return null;
  }
}

export function rememberAgentChoice(choice: AgentChoice, storage: Pick<Storage, 'setItem'> | null = safeStorage(), windowId?: number): void {
  try {
    // Both: the window-scoped copy is what keeps two windows from moving each other, and the bare copy is what a
    // window that has never saved anything yet falls back to.
    storage?.setItem(scoped(AGENT_KEY, windowId), choice.agent);
    storage?.setItem(scoped(ROUTE_KEY, windowId), choice.route);
    storage?.setItem(scoped(EXECUTION_KEY, windowId), choice.execution);
    storage?.setItem(AGENT_KEY, choice.agent);
    storage?.setItem(ROUTE_KEY, choice.route);
    storage?.setItem(EXECUTION_KEY, choice.execution);
  } catch {
    // Remembering the last agent is a convenience only.
  }
}

/**
 * The agent to show when KAI opens: the user's last composer choice first, then the reopened
 * conversation's historical choice, then the Settings default.
 */
export function startupAgentChoice(
  conversation: Pick<ConversationRecord, 'activeAgent' | 'route' | 'execution'> | null | undefined,
  remembered: AgentChoice | null,
  defaults: AgentChoice,
): AgentChoice {
  // The choice in the composer is intentional. Restore it before falling back to a
  // reopened conversation, whose historical route may be different.
  if (remembered) return remembered;
  if (conversation?.activeAgent) return { agent: conversation.activeAgent, route: conversation.route ?? defaults.route, execution: conversation.execution ?? defaults.execution };
  return defaults;
}

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
