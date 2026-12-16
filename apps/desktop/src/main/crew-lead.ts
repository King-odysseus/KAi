import { crewLeadReplySchema, withStudioHelper, type AppSettings, type CrewLeadChatInput, type CrewLeadReply } from '@kai/contracts';
import type { StructuredRequester } from './prompt-guide';
import { ReplyShapeError } from './learning-tutor';
import { readReplyObjects } from './reply-json';

const NAMES = { feature: 'the Crew', card: 'Crew' };
/** How many earlier turns of the chat to send back with the next message. */
const MAX_HISTORY = 16;

export interface CrewLeadPorts {
  settings(): Promise<AppSettings>;
  requester: StructuredRequester;
  /** The project's Studio brief, if it has one, so the Lead starts from what is already known. */
  readBrief(projectId: string): Promise<string | null>;
}

const JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['reply', 'ready', 'goal'],
  properties: {
    reply: { type: 'string' },
    ready: { type: 'boolean' },
    goal: { type: 'string' },
  },
} as const;

export function buildCrewLeadPrompt(input: { message: string; history: CrewLeadChatInput['history']; brief: string | null }): { system: string; user: string } {
  const system = [
    'You are the Lead of a crew of coding agents. You are talking with a person before any crew exists, to work out what they want to build.',
    'Have a short, plain conversation: ask one or two clarifying questions at a time about what it is for, who uses it, and what it must do. Never assume; ask about anything whose answer would change what gets built.',
    'Write for someone who is not very technical: short sentences, no jargon, and say what a term means the first time.',
    'Set "ready" to true only once you have enough to hand the crew a clear brief — otherwise keep it false and keep talking.',
    'Whenever "ready" is true, write "goal": a clear, self-contained brief the crew can start from (what to build, the main things it must do, and what "done" looks like). When not ready, "goal" may be empty.',
    '"reply" is your message to the person, in the first person. Do not put the goal brief inside "reply" unless you are also summarising it conversationally.',
    'Reply with only the JSON object.',
  ].join('\n');
  const turns = input.history.slice(-MAX_HISTORY).map((turn) => `${turn.role === 'user' ? 'Person' : 'Lead'}: ${turn.text}`);
  const user = [
    ...(input.brief ? [`The project already has this brief:\n${input.brief.slice(0, 3_000)}\n`] : []),
    ...(turns.length ? [`The conversation so far:\n${turns.join('\n')}\n`] : []),
    `Person: ${input.message}`,
  ].join('\n');
  return { system, user };
}

/** Reads the model's reply into the Lead's answer, or null when it is not the shape asked for. */
export function parseCrewLeadReply(text: string): CrewLeadReply | null {
  const value = readReplyObjects(text).reverse().find((item) => item && typeof item === 'object' && !Array.isArray(item) && 'reply' in item);
  if (!value || typeof value !== 'object') return null;
  const raw = value as { reply?: unknown; ready?: unknown; goal?: unknown };
  const reply = typeof raw.reply === 'string' ? raw.reply.trim() : '';
  if (!reply) return null;
  const parsed = crewLeadReplySchema.safeParse({
    reply: reply.slice(0, 8_000),
    ready: raw.ready === true,
    goal: typeof raw.goal === 'string' ? raw.goal.trim().slice(0, 8_000) : '',
    note: '',
  });
  return parsed.success ? parsed.data : null;
}

export class DesktopCrewLead {
  constructor(private readonly ports: CrewLeadPorts) {}

  /**
   * One turn of the pre-run chat with the Lead. Optional help, like the interview: when the Prompt Guide model is off
   * or does not answer, the reply says so and the person can still start the crew the ordinary way.
   */
  async chat(input: CrewLeadChatInput): Promise<CrewLeadReply> {
    const settings = withStudioHelper(await this.ports.settings());
    if (!settings.promptGuide.enabled) {
      return { reply: 'The Prompt Guide model is off, so I cannot talk this through yet. Turn it on under Settings, or just write what you want to build and start the crew.', ready: false, goal: '', note: 'prompt-guide-off' };
    }
    const brief = await this.ports.readBrief(input.projectId).catch(() => null);
    try {
      return await this.ports.requester.structuredRequest(
        settings.promptGuide,
        NAMES,
        buildCrewLeadPrompt({ message: input.message, history: input.history, brief }),
        'kai_crew_lead_chat',
        JSON_SCHEMA,
        (content) => {
          const read = parseCrewLeadReply(content);
          if (!read) throw new ReplyShapeError('The Lead\'s reply was not in the shape asked for.');
          return read;
        },
      );
    } catch (error) {
      return { reply: `I could not think that through just now (${error instanceof Error ? error.message.slice(0, 160) : 'no reply'}). You can try again, or write what you want to build and start the crew.`, ready: false, goal: '', note: 'no-reply' };
    }
  }
}
