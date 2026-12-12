import { z } from 'zod';
import { agentIdSchema } from './primitives';

/**
 * The Project Studio's second and third layers. The interview writes one brief; this turns the brief into a set of
 * artifacts under `.kai/spec` that depend on each other, and a board of cards built from those artifacts and from
 * the design.
 *
 * Two rules from the plan live in these types rather than in a prompt:
 * - An artifact that reads another artifact goes **stale** when the one it reads is regenerated.
 * - A card may only reach `done` through a passing check whose recorded file hashes still match the working tree.
 *   `check` carries the run that was recorded; the main process enforces the rest.
 */

/** The artifacts the studio writes. Each is one plain file, so Git versions it and an agent reads it without MCP. */
export const ARTIFACT_KINDS = [
  'brief', 'prd', 'stories', 'stack', 'flows', 'style-guide', 'tokens',
  // The screens to design and build, derived from the stories and the flows.
  'pages',
  // The handoff set: what an agent or a person needs to pick the project up without re-reading everything.
  'decisions', 'architecture', 'conventions', 'acceptance', 'risks', 'glossary', 'setup',
] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];
export const artifactKindSchema = z.enum(ARTIFACT_KINDS);

/** Where each artifact lives, relative to the project root. The interview owns `brief`; the rest are generated. */
export const ARTIFACT_PATHS: Record<ArtifactKind, string> = {
  brief: '.kai/spec/brief.md',
  prd: '.kai/spec/prd.md',
  stories: '.kai/spec/stories.md',
  stack: '.kai/spec/stack.md',
  flows: '.kai/spec/flows.md',
  'style-guide': '.kai/spec/design/style-guide.md',
  tokens: '.kai/spec/design/tokens.json',
  pages: '.kai/spec/pages.md',
  decisions: '.kai/spec/decisions.md',
  architecture: '.kai/spec/architecture.md',
  conventions: '.kai/spec/conventions.md',
  acceptance: '.kai/spec/acceptance.md',
  risks: '.kai/spec/risks.md',
  glossary: '.kai/spec/glossary.md',
  setup: '.kai/spec/setup.md',
};

/**
 * The same files relative to the spec root, which is what `SpecStore` takes: it prepends `.kai/spec` itself, so
 * handing it the path above would write to `.kai/spec/.kai/spec/brief.md`.
 */
export const ARTIFACT_SPEC_PATHS: Record<ArtifactKind, string> = {
  brief: 'brief.md',
  prd: 'prd.md',
  stories: 'stories.md',
  stack: 'stack.md',
  flows: 'flows.md',
  'style-guide': 'design/style-guide.md',
  tokens: 'design/tokens.json',
  pages: 'pages.md',
  decisions: 'decisions.md',
  architecture: 'architecture.md',
  conventions: 'conventions.md',
  acceptance: 'acceptance.md',
  risks: 'risks.md',
  glossary: 'glossary.md',
  setup: 'setup.md',
};

/** Written by code from the board and the artifacts, never by a model, and never part of the dependency table. */
export const STUDIO_STATUS_PATH = 'status.md';
/** Where reference images for the look of the project are kept, and the description written from them. */
export const STUDIO_STYLE_REFERENCES_DIR = 'design/references';
export const STUDIO_STYLE_REFERENCE_NOTES_PATH = 'design/style-reference.md';
/** The agent instructions file lives in the project root so any agent finds it, not only KAI's. */
export const AGENTS_FILE = 'AGENTS.md';

/** The catalog's own artifact. Written by code, never by a model, so it is always readable. */
export const STUDIO_ARTIFACTS_PATH = 'artifacts.json';

/** What KAI read from open-pencil, kept so a redesign can be told from an unchanged design without asking again. */
export const STUDIO_DESIGN_PATH = 'design/design.json';

/**
 * What each artifact reads. Staleness is a walk of this table, so it is decided in one place instead of in prompts.
 * `brief` is the root: everything below it drifts when it changes.
 */
export const ARTIFACT_DEPENDENCIES: Record<ArtifactKind, readonly ArtifactKind[]> = {
  brief: [],
  prd: ['brief'],
  stories: ['prd'],
  stack: ['brief'],
  flows: ['stories'],
  'style-guide': ['brief', 'stack'],
  tokens: ['style-guide'],
  pages: ['stories', 'flows'],
  decisions: ['brief', 'stack'],
  architecture: ['stack', 'flows'],
  conventions: ['stack'],
  acceptance: ['stories'],
  risks: ['prd'],
  glossary: ['brief'],
  setup: ['stack'],
};

export const artifactEntrySchema = z
  .object({
    kind: artifactKindSchema,
    /** Project-relative, forward slashes. */
    path: z.string().min(1).max(300),
    /** 0 before the file exists; the version each write reports, so history keeps the copy it replaced. */
    version: z.number().int().min(0),
    updatedAt: z.string().min(1),
    /** The model that wrote it, or `code` while it is a seed, or `user` after a hand edit. */
    generatedBy: z.string().min(1).max(120),
    dependsOn: z.array(artifactKindSchema),
    /** True when something it reads has been regenerated since this copy was written. */
    stale: z.boolean(),
    staleReason: z.string().max(300).nullable(),
  })
  .strict();
export type ArtifactEntry = z.infer<typeof artifactEntrySchema>;

export const studioArtifactsSchema = z
  .object({
    schemaVersion: z.literal(1),
    artifacts: z.array(artifactEntrySchema),
  })
  .strict();
export type StudioArtifacts = z.infer<typeof studioArtifactsSchema>;

export function createStudioArtifacts(): StudioArtifacts {
  return { schemaVersion: 1, artifacts: [] };
}

/** Every artifact that (directly or through others) reads `kind`, so a write can mark them all stale. */
export function dependentsOf(kind: ArtifactKind): ArtifactKind[] {
  const found: ArtifactKind[] = [];
  const walk = (target: ArtifactKind): void => {
    for (const candidate of ARTIFACT_KINDS) {
      if (!ARTIFACT_DEPENDENCIES[candidate].includes(target) || found.includes(candidate)) continue;
      found.push(candidate);
      walk(candidate);
    }
  };
  walk(kind);
  return found;
}

/** The artifacts that read `kind`. */
export function directDependencies(kind: ArtifactKind): ArtifactKind[] {
  return [...ARTIFACT_DEPENDENCIES[kind]];
}

// --- The design --------------------------------------------------------------------------------------------

/**
 * One thing in the design the board makes a card of: a component, or a page the editor marked as a screen. `id` is
 * the open-pencil node id, so a card always points back at the node it was drawn from.
 */
export const designComponentSchema = z
  .object({
    id: z.string().min(1).max(300),
    name: z.string().min(1).max(300),
    page: z.string().max(300).default(''),
    /** True for a page (a screen) and false for a component. */
    screen: z.boolean().default(false),
  })
  .strict();
export type DesignComponent = z.infer<typeof designComponentSchema>;

/** What the last pull from open-pencil saw. `hashes` is one hash per node id, which is how a redesign is detected. */
export const studioDesignSchema = z
  .object({
    schemaVersion: z.literal(1),
    endpoint: z.string().max(300),
    pulledAt: z.string().min(1),
    treeHash: z.string().max(120),
    hashes: z.record(z.string(), z.string()),
    components: z.array(designComponentSchema),
  })
  .strict();
export type StudioDesign = z.infer<typeof studioDesignSchema>;

export function createStudioDesign(endpoint = ''): StudioDesign {
  return { schemaVersion: 1, endpoint, pulledAt: new Date(0).toISOString(), treeHash: '', hashes: {}, components: [] };
}

/** The node ids whose hash moved between two pulls. */
export function redesignedNodes(before: StudioDesign, after: StudioDesign): string[] {
  return Object.keys(after.hashes).filter((id) => before.hashes[id] !== after.hashes[id]);
}


// --- The board ---------------------------------------------------------------------------------------------
export const BOARD_STATUSES = ['backlog', 'ready', 'inProgress', 'review', 'done', 'blocked'] as const;
export type BoardStatus = (typeof BOARD_STATUSES)[number];
export const boardStatusSchema = z.enum(BOARD_STATUSES);

export const CARD_KINDS = ['backend', 'component', 'page', 'flow', 'chore'] as const;
export type CardKind = (typeof CARD_KINDS)[number];
export const cardKindSchema = z.enum(CARD_KINDS);

/** The run and check a card was closed on. Kept so `done` can be re-checked, not just trusted. */
export const cardCheckSchema = z
  .object({
    /** The `VerificationRun` id whose hashes must still match the working tree. */
    runId: z.string().min(1),
    at: z.string().min(1),
    /** The visual check's pass, for `component` and `page` cards; null for the rest. */
    visual: z.enum(['passed', 'failed', 'unknown', 'skipped']).nullable(),
    screenshots: z.array(z.string()).default([]),
    /** Evidence attached to each acceptance criterion. Optional for boards written before criterion evidence existed. */
    acceptanceEvidence: z.array(z.object({
      criterion: z.string().min(1).max(400),
      status: z.enum(['passed', 'failed', 'unknown']),
      evidence: z.string().max(1_000),
      /** The matching `BoardCard.acceptanceCriteria[].id`, when the card had stable criterion ids at the time this
       *  was recorded. Absent for evidence recorded before criteria had ids, or if the criterion's wording no
       *  longer matches any current criterion (it was edited or removed) — `criterion` text is still authoritative
       *  for matching; this id is additive, for linking evidence to a criterion across tools (e.g. a future C1
       *  lesson), not a replacement for the text match in `doneBlockedBy`. */
      criterionId: z.string().min(1).max(40).optional(),
    }).strict()).max(20).optional(),
  })
  .strict();
export type CardCheck = z.infer<typeof cardCheckSchema>;

export const cardRunSchema = z
  .object({
    agent: z.string().min(1).max(120),
    model: z.string().max(120).nullable().default(null),
    at: z.string().min(1),
    /** The conversation that performed this attempt, when KAI created one. */
    conversationId: z.string().min(1).optional(),
    /** Files the run changed, project-relative, so a reviewer can see the card's footprint. */
    files: z.array(z.string()).default([]),
  })
  .strict();
export type CardRun = z.infer<typeof cardRunSchema>;

/** A stable identity for one acceptance criterion's current wording — see `deriveAcceptanceCriteria`. */
export const acceptanceCriterionSchema = z.object({ id: z.string().min(1).max(40), text: z.string().min(1).max(400) }).strict();
export type AcceptanceCriterion = z.infer<typeof acceptanceCriterionSchema>;

/** A short, deterministic id for a criterion's exact current wording — same text always hashes to the same id, a
 *  changed word always hashes to a different one. FNV-1a is used only for a compact stable key, not for security. */
function shortCriterionId(text: string): string {
  const normalized = text.trim().toLowerCase();
  let hash = 2166136261;
  for (let index = 0; index < normalized.length; index += 1) {
    hash ^= normalized.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `c${(hash >>> 0).toString(36)}`;
}

/** Recomputes every acceptance criterion's id from its current text. Exported so the one production writer of
 *  `acceptanceEvidence` (`autopilot.ts`) can resolve a criterion's id without re-deriving the hash itself. */
export function deriveAcceptanceCriteria(acceptance: readonly string[]): AcceptanceCriterion[] {
  return acceptance.map((text) => ({ id: shortCriterionId(text), text }));
}

export const boardCardSchema = z
  .object({
    id: z.string().min(1).max(120),
    title: z.string().trim().min(1).max(200),
    kind: cardKindSchema,
    /** The story this card implements, from `stories.md`. */
    story: z.string().max(4_000).default(''),
    acceptance: z.array(z.string().max(400)).max(20).default([]),
    /**
     * `acceptance`'s own ids, recomputed on every parse (see the `.transform` below) rather than trusted from
     * input — so no card-writing call site has to maintain this itself. An id is stable for as long as its text
     * does not change (an edit mints a new one for that entry; unrelated entries keep theirs), which is enough to
     * link evidence and future C1 lessons to a specific criterion without disturbing the existing text-based
     * matching in `doneBlockedBy`.
     */
    acceptanceCriteria: z.array(acceptanceCriterionSchema).max(20).default([]),
    /** The prompt the agent works from; seeded from the story and refined before the card is claimed. */
    prompt: z.string().max(20_000).default(''),
    /** The open-pencil node id when the design produced this card, else null. */
    designRef: z.string().max(300).nullable().default(null),
    /** The path this card is reached at, so the visual check knows which screen to open. */
    route: z.string().max(300).default(''),
    /** Card ids that must be `done` before this card is `ready`. */
    dependsOn: z.array(z.string()).max(50).default([]),
    /** Artifacts this card reads. When one goes stale, so does the card. */
    needsArtifacts: z.array(artifactKindSchema).default([]),
    status: boardStatusSchema.default('backlog'),
    /** A user decision from Review; required before Done when the board gate is enabled. */
    reviewDecision: z.enum(['accepted', 'rejected']).nullable().default(null),
    /** Free-form check labels the card must satisfy, shown to the agent and the reviewer. */
    checks: z.array(z.string().max(200)).max(20).default([]),
    check: cardCheckSchema.nullable().default(null),
    runs: z.array(cardRunSchema).max(50).default([]),
    notes: z.string().max(4_000).default(''),
    stale: z.boolean().default(false),
    staleReason: z.string().max(300).nullable().default(null),
    /** Set while an agent holds the card, so two agents never take the same one. */
    claimedBy: z.string().max(120).nullable().default(null),
    /** Who last moved the card, and when: a person dragging it, an agent working it, or the automatic check. */
    movedBy: z.enum(['user', 'agent', 'check']).nullable().default(null),
    movedAt: z.string().min(1).nullable().default(null),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
  })
  .strict()
  // Input never has to supply a correct `acceptanceCriteria` (or any at all, since it defaults to `[]` above) —
  // every parse recomputes it from `acceptance`, so every one of the many call sites that build a card by
  // spreading a previous one through `boardCardSchema.parse({ ...card, ... })` gets it for free and in sync,
  // even where `acceptance` itself was just edited.
  .transform((card) => ({ ...card, acceptanceCriteria: deriveAcceptanceCriteria(card.acceptance) }));
export type BoardCard = z.infer<typeof boardCardSchema>;

export const studioBoardAppendInputSchema = z.object({
  projectId: z.string().min(1),
  expectedRevision: z.number().int().nonnegative(),
  cards: z.array(boardCardSchema).min(1).max(50),
}).strict();
export type StudioBoardAppendInput = z.infer<typeof studioBoardAppendInputSchema>;

export const studioBoardSchema = z
  .object({
    schemaVersion: z.literal(1),
    /**
     * Bumped on every write, and the basis of the board's stale-write check: a writer that read revision N and finds
     * the file at a different revision is writing over something it never saw. Boards written before revisioning
     * existed default to 0 rather than failing to load.
     */
    revision: z.number().int().nonnegative().default(0),
    /** Configurable gate: cards cannot move to Done until their latest review is accepted. */
    requireAcceptance: z.boolean().default(true),
    cards: z.array(boardCardSchema),
  })
  .strict();
export type StudioBoard = z.infer<typeof studioBoardSchema>;

export const boardCardReviewInputSchema = z.object({
  projectId: z.string().min(1),
  cardId: z.string().min(1),
  verdict: z.enum(['accept', 'reject']),
}).strict();
export type BoardCardReviewInput = z.infer<typeof boardCardReviewInputSchema>;
export const studioBoardAcceptanceInputSchema = z.object({ projectId: z.string().min(1), required: z.boolean() }).strict();
export type StudioBoardAcceptanceInput = z.infer<typeof studioBoardAcceptanceInputSchema>;

export function createStudioBoard(): StudioBoard {
  return { schemaVersion: 1, revision: 0, requireAcceptance: true, cards: [] };
}

/**
 * Whether a card's dependency stands in its way. A card that is not on the board cannot be waited on: it was renamed,
 * merged into another or removed, and a wait that nothing can ever end left the card behind it queued for good (and
 * the whole run stopped one card short of finished). Only a card that exists and is not done blocks.
 */
export function dependencyBlocks(id: string, byId: ReadonlyMap<string, Pick<BoardCard, 'status'>>): boolean {
  const dependency = byId.get(id);
  return dependency !== undefined && dependency.status !== 'done';
}

/** The cards an agent could pick up right now: `ready`, unclaimed, and every dependency already `done`. */
export function readyCards(board: StudioBoard): BoardCard[] {
  const byId = new Map(board.cards.map((card) => [card.id, card]));
  return board.cards.filter((card) => {
    if (card.status !== 'ready' || card.claimedBy) return false;
    return !card.dependsOn.some((id) => dependencyBlocks(id, byId));
  });
}

/** UI cards are the ones a screenshot can judge: components, pages and the flows that join pages. */
export function isUiCard(card: Pick<BoardCard, 'kind'>): boolean {
  return card.kind === 'component' || card.kind === 'page';
}

/**
 * Whether a card is closed on a passing screenshot. A page always is. A component is only when it owns a route: one
 * with none lives inside a page (the board's own prompt says to leave it empty), so it is seen through that page and
 * needs the build check alone. Asking it for a route it does not have left such cards unclosable.
 */
/**
 * Whether a card is a surface the operating system draws rather than a screen in the app: a Windows toast, the
 * notification centre, the tray, the taskbar, a native file dialog.
 *
 * The board treated "Reminder notification (OS toasts)" as a page, and the screen check compared it with the design
 * frame, which showed the toast on a mock-up of the Windows desktop. So the agent built a web page with a fake
 * desktop, a fake taskbar and a fake notification centre, which is what the check rewarded, instead of raising a real
 * notification. Judged by the title alone, so an in-app screen whose story merely mentions a notification is not
 * caught by mistake.
 */
export function isSystemSurface(card: Partial<Pick<BoardCard, 'title'>>): boolean {
  return SYSTEM_SURFACE.test(card.title ?? '');
}

const SYSTEM_SURFACE = /\b(?:os|system|windows|native)[ -](?:toasts?|notifications?|tray|taskbar|dialogs?|file pickers?|folder pickers?|menus?)\b|\bnotification cent(?:er|re)\b|\btray (?:icon|menu)s?\b|\btaskbar\b|\bjump ?lists?\b/i;

/** A page the board still has to be told the address of. A system surface has none, so it never needs one. */
export function lacksRoute(card: { kind: string; route: string; title?: string }): boolean {
  return card.kind === 'page' && !card.route.trim() && !isSystemSurface(card);
}

export function needsScreenCheck(card: Pick<BoardCard, 'kind' | 'route'> & Partial<Pick<BoardCard, 'title'>>): boolean {
  // The operating system draws it, so there is nothing in the app's window to photograph and compare.
  if (isSystemSurface(card)) return false;
  return card.kind === 'page' || (card.kind === 'component' && card.route.trim() !== '');
}

/** The artifacts a card of each kind reads, so a generated card is wired into the dependency graph by default. */
export function defaultNeeds(kind: CardKind): ArtifactKind[] {
  if (kind === 'component' || kind === 'page' || kind === 'flow') return ['tokens'];
  if (kind === 'backend') return ['stack'];
  return ['stories'];
}

/**
 * What the model returns when the studio turns the stories into a board. Keys are local refs so dependencies between
 * cards can be expressed before ids exist; `cardsFromDraft` resolves them.
 */
export const studioCardDraftSchema = z
  .object({
    key: z.string().trim().min(1).max(60),
    title: z.string().trim().min(1).max(200),
    kind: cardKindSchema,
    story: z.string().max(4_000).default(''),
    acceptance: z.array(z.string().max(400)).max(20).default([]),
    route: z.string().max(300).default(''),
    dependsOnKeys: z.array(z.string().max(60)).max(50).default([]),
  })
  .strict();
export type StudioCardDraft = z.infer<typeof studioCardDraftSchema>;

export const studioBoardDraftSchema = z.object({ cards: z.array(studioCardDraftSchema).max(200) }).strict();
export type StudioBoardDraft = z.infer<typeof studioBoardDraftSchema>;

// --- The visual check --------------------------------------------------------------------------------------

/**
 * The sizes a UI card is captured at: a phone, a laptop and a large monitor. A layout that only holds at one is not
 * done. The wide size is there because a layout built and checked at 1280px can leave a third of a 1920px screen
 * empty, and nothing looked at that width before.
 */
export const UI_CHECK_VIEWPORTS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'wide', width: 1920, height: 1080 },
] as const;
export type UiCheckViewport = (typeof UI_CHECK_VIEWPORTS)[number];
export const UI_CHECK_THEMES = ['light', 'dark'] as const;
export type UiCheckTheme = (typeof UI_CHECK_THEMES)[number];

/** The states a card must be able to show, since a screen that has none of them is not finished. */
export const UI_REQUIRED_STATES = ['empty', 'loading', 'error', 'disabled'] as const;
export type UiRequiredState = (typeof UI_REQUIRED_STATES)[number];

/** Where a card's screenshots live, relative to `.kai/spec`: one folder per card, one per run. */
export function uiCheckDir(cardId: string, stamp: string): string {
  const safeCard = cardId.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 80) || 'card';
  const safeStamp = stamp.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 40);
  return `board/${safeCard}/${safeStamp}`;
}

/** One line of the visual report. `id` is stable so the UI can group by it across runs. */
export const uiCheckOutcomeSchema = z
  .object({
    id: z.string().min(1).max(60),
    label: z.string().min(1).max(200),
    passed: z.boolean(),
    /** Older saved results omit this; new checks distinguish failures from checks that were not run. */
    status: z.enum(['passed', 'failed', 'unknown', 'not-applicable']).optional(),
    detail: z.string().max(600).default(''),
  })
  .strict();
export type UiCheckOutcome = z.infer<typeof uiCheckOutcomeSchema>;

/** What one run of the visual check concluded, and the screenshots it judged. */
export const uiCheckResultSchema = z
  .object({
    cardId: z.string().min(1).max(120),
    at: z.string().min(1),
    passed: z.boolean(),
    route: z.string().max(500).default(''),
    outcomes: z.array(uiCheckOutcomeSchema),
    /** Paths relative to the project root, so a reviewer can open them without guessing. */
    screenshots: z.array(z.string()).default([]),
  })
  .strict();
export type UiCheckResult = z.infer<typeof uiCheckResultSchema>;

// --- IPC inputs --------------------------------------------------------------------------------------------

export const studioProjectInputSchema = z.object({ projectId: z.string().min(1) }).strict();
export type StudioProjectInput = z.infer<typeof studioProjectInputSchema>;

/** `adopt` accepts the document the editor holds even when it shares nothing with the one last pulled. */
export const studioDesignPullInputSchema = z.object({ projectId: z.string().min(1), adopt: z.boolean().optional() }).strict();

export const studioArtifactInputSchema = z
  .object({ projectId: z.string().min(1), kind: artifactKindSchema })
  .strict();
export type StudioArtifactInput = z.infer<typeof studioArtifactInputSchema>;

/**
 * The artifacts to write in one go, chosen by the person. The dependency table still decides the order, and only
 * the chosen kinds are written: picking "just the design" writes the style guide, tokens and pages without dragging
 * the PRD and stories along. `pages` and `style-guide` fall back to the brief when an input they normally read has
 * not been written, which is what makes a design-only plan possible.
 */
export const studioArtifactsGenerateSelectedInputSchema = z
  .object({
    projectId: z.string().min(1),
    kinds: z.array(artifactKindSchema).min(1).max(ARTIFACT_KINDS.length),
  })
  .strict();
export type StudioArtifactsGenerateSelectedInput = z.infer<typeof studioArtifactsGenerateSelectedInputSchema>;

/** What a selective write did: the catalog as it now stands, what was written, and what could not be. */
export const studioArtifactsGenerationResultSchema = z
  .object({
    artifacts: studioArtifactsSchema,
    wrote: z.array(artifactKindSchema),
    failed: z.array(z.object({ kind: artifactKindSchema, reason: z.string().max(2_000) }).strict()),
  })
  .strict();
export type StudioArtifactsGenerationResult = z.infer<typeof studioArtifactsGenerationResultSchema>;

// --- Studio chat: saying what a page is, and changing the plan -------------------------------------------------

/**
 * One change the Studio chat proposes, never one it has already made.
 *
 * The person approves a change set before anything is written, so every action is small enough to read and to
 * refuse on its own. `summary` is the line the person sees; the other fields are what applying it uses.
 *
 * - `link` pairs a page drawn in open-pencil with the screen the plan already carries, under a different name. That
 *   is the missing-route case: the planned card never got its design, and the drawn page looked unplanned.
 * - `add` creates one piece of the feature: a page (with its pages section and route), or a component, endpoint,
 *   flow or chore card. `dependsOn` names the cards it waits on, by title or id, so the new work is wired into the
 *   board rather than dropped beside it. `designName` names a page already drawn in open-pencil, when the new screen
 *   is the one the person just drew.
 * - `story` adds the feature's story to `stories.md`, with its acceptance criteria.
 * - `remove` takes a screen out of the plan and off the board. The OpenPencil page is kept unless `deletePage` is set,
 *   because deleting a drawing is not reversible from KAI.
 * - `route` sets or corrects the route a card is checked at, and writes the same route into the pages heading.
 * - `generate` rewrites the chosen artifacts, through the same dependency order and fallbacks a selective write uses.
 */
export const studioPlanActionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('link'),
    summary: z.string().trim().min(1).max(300),
    designName: z.string().trim().min(1).max(300),
    screenName: z.string().trim().min(1).max(300),
  }).strict(),
  z.object({
    kind: z.literal('add'),
    summary: z.string().trim().min(1).max(300),
    /** The kind of card. A page also gets a section in the pages inventory. */
    cardKind: z.enum(CARD_KINDS).default('page'),
    title: z.string().trim().min(1).max(120),
    route: z.string().trim().max(300).default(''),
    purpose: z.string().trim().max(2_000).default(''),
    /** The story this card implements. A page's purpose is used when this is empty. */
    story: z.string().trim().max(4_000).default(''),
    acceptance: z.array(z.string().trim().min(1).max(400)).max(20).default([]),
    /** Card titles or ids that must be done first. Resolved against the board after the whole set is applied. */
    dependsOn: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
    designName: z.string().trim().max(300).nullable().default(null),
  }).strict(),
  z.object({
    kind: z.literal('story'),
    summary: z.string().trim().min(1).max(300),
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().max(4_000).default(''),
    acceptance: z.array(z.string().trim().min(1).max(400)).max(20).default([]),
  }).strict(),
  z.object({
    kind: z.literal('remove'),
    summary: z.string().trim().min(1).max(300),
    screenName: z.string().trim().min(1).max(300),
    deletePage: z.boolean().default(false),
  }).strict(),
  z.object({
    kind: z.literal('route'),
    summary: z.string().trim().min(1).max(300),
    screenName: z.string().trim().min(1).max(300),
    route: z.string().trim().min(1).max(300),
  }).strict(),
  z.object({
    kind: z.literal('generate'),
    summary: z.string().trim().min(1).max(300),
    artifacts: z.array(artifactKindSchema).min(1).max(ARTIFACT_KINDS.length),
  }).strict(),
]);
export type StudioPlanAction = z.infer<typeof studioPlanActionSchema>;

/**
 * What the person is asking for. `ask` may answer without changing anything; `screen` corrects one screen; `feature`
 * must produce a change set. It is the Studio chat's equivalent of the Composer's intent control.
 */
export const studioPlanIntentSchema = z.enum(['ask', 'screen', 'feature']);
export type StudioPlanIntent = z.infer<typeof studioPlanIntentSchema>;

export const studioPlanChatInputSchema = z
  .object({
    projectId: z.string().min(1),
    message: z.string().trim().min(1).max(20_000),
    intent: studioPlanIntentSchema.default('feature'),
    // The last few turns of the chat, oldest first, so a follow-up ("do that for the other page too") is read as
    // continuing the conversation instead of a fresh request.
    history: z.array(z.object({
      role: z.enum(['user', 'assistant']),
      text: z.string().trim().min(1).max(4_000),
    }).strict()).max(12).default([]),
  })
  .strict();
export type StudioPlanChatInput = z.infer<typeof studioPlanChatInputSchema>;

/**
 * The assistant's answer: what it understood, and the changes it proposes. It has written nothing yet.
 * `dropped` counts proposed changes that did not match the action schema, so the UI can say a reply was partly
 * unusable instead of quietly showing an empty change set.
 */
export const studioPlanChatResultSchema = z
  .object({
    reply: z.string().trim().min(1).max(8_000),
    actions: z.array(studioPlanActionSchema).max(24).default([]),
    dropped: z.number().int().nonnegative().default(0),
  })
  .strict();
export type StudioPlanChatResult = z.infer<typeof studioPlanChatResultSchema>;

/** Where a delivery request is handled, so the plan chat can point there instead of proposing design work. */
export const STUDIO_DELIVERY_REPLY = 'Commit, push, build, install and run happen in the Workspace or Build with me for this project, not in the Studio plan chat.';

/** The parts of a Studio chat turn, reported as they happen so the thread can say what it is doing. */
export const STUDIO_PLAN_STAGES = ['reading-plan', 'reading-design', 'asking-model', 'extracting-actions', 'done', 'failed'] as const;
export const studioPlanStageSchema = z.enum(STUDIO_PLAN_STAGES);
export type StudioPlanStage = z.infer<typeof studioPlanStageSchema>;
export const studioPlanProgressSchema = z
  .object({ projectId: z.string().min(1), stage: studioPlanStageSchema })
  .strict();
export type StudioPlanProgress = z.infer<typeof studioPlanProgressSchema>;

export const studioPlanApplyInputSchema = z
  .object({ projectId: z.string().min(1), actions: z.array(studioPlanActionSchema).min(1).max(24) })
  .strict();
export type StudioPlanApplyInput = z.infer<typeof studioPlanApplyInputSchema>;

/** What applying a change set did. Every action that failed is named, so a partly applied set is never silent. */
export const studioPlanApplyResultSchema = z
  .object({
    board: studioBoardSchema,
    artifacts: studioArtifactsSchema,
    design: studioDesignSchema,
    pages: z.string(),
    applied: z.array(z.string()).default([]),
    failed: z.array(z.object({ summary: z.string().max(300), reason: z.string().max(2_000) }).strict()).default([]),
  })
  .strict();
export type StudioPlanApplyResult = z.infer<typeof studioPlanApplyResultSchema>;

/** The reference images for a project's look, with a small preview of each, and the description written from them. */
export const studioStyleReferencesSchema = z
  .object({
    images: z.array(z.object({ name: z.string().min(1).max(120), size: z.number().int().min(0), preview: z.string().nullable() }).strict()),
    notes: z.string().nullable(),
  })
  .strict();
export type StudioStyleReferences = z.infer<typeof studioStyleReferencesSchema>;

export const studioStyleReferenceAddInputSchema = z
  .object({ projectId: z.string().min(1), name: z.string().min(1).max(200), data: z.string().min(1).max(6_000_000) })
  .strict();
export type StudioStyleReferenceAddInput = z.infer<typeof studioStyleReferenceAddInputSchema>;

export const studioStyleReferenceRemoveInputSchema = z
  .object({ projectId: z.string().min(1), name: z.string().min(1).max(200) })
  .strict();
export type StudioStyleReferenceRemoveInput = z.infer<typeof studioStyleReferenceRemoveInputSchema>;

/** Whether KAI is set up to reach open-pencil, without ever returning the token itself. */
export const openPencilStatusSchema = z
  .object({ endpoint: z.string(), enabled: z.boolean(), tokenStored: z.boolean() })
  .strict();
export type OpenPencilStatus = z.infer<typeof openPencilStatusSchema>;

export const openPencilSaveInputSchema = z
  .object({
    endpoint: z.string().trim().url().max(300),
    // Left out to keep the token already stored; the editor must be started with the same one.
    token: z.string().trim().max(500).optional(),
    enabled: z.boolean(),
  })
  .strict();
export type OpenPencilSaveInput = z.infer<typeof openPencilSaveInputSchema>;

export const openPencilTestResultSchema = z.object({ ok: z.boolean(), message: z.string() }).strict();
export type OpenPencilTestResult = z.infer<typeof openPencilTestResultSchema>;

/** A hand edit from the artifact viewer. The text is the whole file, so a save replaces it. */
export const studioArtifactSaveInputSchema = z
  .object({ projectId: z.string().min(1), kind: artifactKindSchema, content: z.string().max(400_000) })
  .strict();
export type StudioArtifactSaveInput = z.infer<typeof studioArtifactSaveInputSchema>;

export const studioBoardCardInputSchema = z
  .object({ projectId: z.string().min(1), cardId: z.string().min(1).max(120) })
  .strict();
export type StudioBoardCardInput = z.infer<typeof studioBoardCardInputSchema>;

export const studioBoardMoveInputSchema = z
  .object({
    projectId: z.string().min(1),
    cardId: z.string().min(1).max(120),
    status: boardStatusSchema,
    note: z.string().max(4_000).default(''),
  })
  .strict();
export type StudioBoardMoveInput = z.infer<typeof studioBoardMoveInputSchema>;

export const studioBoardClaimInputSchema = z
  .object({ projectId: z.string().min(1), cardId: z.string().min(1).max(120), agent: z.string().min(1).max(120) })
  .strict();
export type StudioBoardClaimInput = z.infer<typeof studioBoardClaimInputSchema>;

/** The route a component or page card is checked at. A blank route clears it and parks the card again. */
export const studioBoardRouteInputSchema = z
  .object({
    projectId: z.string().min(1),
    cardId: z.string().min(1).max(120),
    route: z.string().max(300),
    /** Says the card is not a screen of its own, so it needs no route: a label, a note, a dialog inside another screen. */
    notAScreen: z.boolean().optional(),
  })
  .strict();
export type StudioBoardRouteInput = z.infer<typeof studioBoardRouteInputSchema>;

/** A user's conversational correction for the Design agent, with an optional screenshot as visual context. */
export const studioDesignChatInputSchema = z
  .object({
    projectId: z.string().min(1),
    message: z.string().trim().min(1).max(20_000),
    imageDataUrl: z.string().max(8_000_000).optional(),
    stepId: z.string().min(1).max(128),
    /** Scopes the turn to one page's board card and drawn screen instead of the whole project. */
    pageName: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type StudioDesignChatInput = z.infer<typeof studioDesignChatInputSchema>;

export const studioDesignChatResultSchema = z
  .object({ status: z.enum(['completed', 'failed']), output: z.string(), error: z.string().optional(), costUsd: z.number().nonnegative().optional() })
  .strict();
export type StudioDesignChatResult = z.infer<typeof studioDesignChatResultSchema>;

/** Asks for one screenshot of a page exactly as open-pencil currently shows it. */
export const studioDesignScreenshotInputSchema = z
  .object({ projectId: z.string().min(1), pageId: z.string().min(1).max(300) })
  .strict();
export type StudioDesignScreenshotInput = z.infer<typeof studioDesignScreenshotInputSchema>;

export const studioDesignScreenshotResultSchema = z.object({ dataUrl: z.string().min(1) }).strict();
export type StudioDesignScreenshotResult = z.infer<typeof studioDesignScreenshotResultSchema>;

export const studioRouteSuggestionSchema = z
  .object({ cardId: z.string().min(1).max(120), route: z.string().min(1).max(300), confidence: z.enum(['high', 'medium']), reason: z.string().max(500) })
  .strict();
export type StudioRouteSuggestion = z.infer<typeof studioRouteSuggestionSchema>;

export const studioRouteRepairInputSchema = z.object({ projectId: z.string().min(1) }).strict();
export const studioRouteRepairResultSchema = z.object({ suggestions: z.array(studioRouteSuggestionSchema), unresolved: z.array(z.string()) }).strict();
export type StudioRouteRepairResult = z.infer<typeof studioRouteRepairResultSchema>;

/** How many cards one "work the board" click runs, and with which agent and model. */
export const studioBoardWorkInputSchema = z
  .object({
    projectId: z.string().min(1),
    maxCards: z.number().int().min(1).max(12).default(1),
    agent: agentIdSchema.optional(),
    model: z.string().min(1).max(100).optional(),
  })
  .strict();
export type StudioBoardWorkInput = z.infer<typeof studioBoardWorkInputSchema>;

/** What one visual-check run answers with: the card as it now stands, and the report it was judged on. */
export const studioUiCheckResultSchema = z
  .object({
    card: boardCardSchema,
    result: uiCheckResultSchema,
  })
  .strict();
export type StudioUiCheckResult = z.infer<typeof studioUiCheckResultSchema>;

/** What one pull from open-pencil answers with: the design it read, the board it produced, and what moved. */
export const studioDesignPullSchema = z
  .object({
    design: studioDesignSchema,
    board: studioBoardSchema,
    /** The node ids the design changed since the last pull. */
    changed: z.array(z.string()),
    /** False when the token file was already identical, so the artifact's version did not move. */
    tokensChanged: z.boolean(),
    /** How many design tokens the pull read. The style guide itself is written by a model, from these. */
    tokenCount: z.number(),
    /**
     * The pull read no tokens while the project already had some, so the token file was left alone.
     *
     * This is what an editor open on the wrong document looks like, and it is said out loud rather than passed over:
     * the alternative is an empty token file, or a silent nothing where the person expected a change.
     */
    tokensPreserved: z.boolean(),
    /**
     * The editor is open on a different document from the one this project's design came from, so nothing was
     * folded in. Its pages share no node id with this project's, which is what two documents look like.
     */
    differentDocument: z.boolean(),
  })
  .strict();
export type StudioDesignPull = z.infer<typeof studioDesignPullSchema>;

/**
 * Whether open-pencil can be read right now, and whether what it holds is what the project last pulled. It is a cheap
 * look, not a pull: it never launches the editor and never switches the page the person is drawing on.
 */
export const studioDesignStatusSchema = z
  .object({
    state: z.enum(['running', 'not-running', 'not-configured', 'token-mismatch', 'unreachable']),
    /** One plain sentence for the Design tab. */
    message: z.string(),
    /** Screens the editor reports now, when it answered. */
    livePages: z.number().int().nonnegative().nullable(),
    /** Whether the editor's pages are the ones the last pull recorded; null when it could not be asked. */
    inSync: z.boolean().nullable(),
    pulledAt: z.string().nullable(),
  })
  .strict();
export type StudioDesignStatus = z.infer<typeof studioDesignStatusSchema>;

/** One prompt handed to a design-build step: the foundation, or one screen.
 * `stepId` is minted by the caller, before the step starts, so it can subscribe to that step's live tool-call
 * events (on the existing `agents:event` channel) ahead of making the call — the response alone would arrive too
 * late to show anything while the step is still running. */
export const studioDesignBuildStepInputSchema = z
  .object({ projectId: z.string().min(1), prompt: z.string().trim().min(1).max(20_000), stepId: z.string().min(1).max(128) })
  .strict();
export type StudioDesignBuildStepInput = z.infer<typeof studioDesignBuildStepInputSchema>;

/** Stops one design-build step's turn. `stepId` is the id that step was started with. */
export const studioDesignBuildCancelInputSchema = z
  .object({ projectId: z.string().min(1), stepId: z.string().min(1).max(128) })
  .strict();
export type StudioDesignBuildCancelInput = z.infer<typeof studioDesignBuildCancelInputSchema>;

/**
 * Renames one screen: its `pages.md` heading and, when it is drawn, its open-pencil page too, so the checklist keeps
 * matching it. `currentName` is the heading (or, for a page that is only in open-pencil, the page name) as it reads
 * now — the same text both the splice and the page lookup identify it by. `name` is capped at 80, the cap
 * `parsePages` puts on a heading.
 */
export const studioDesignPageRenameInputSchema = z
  .object({ projectId: z.string().min(1), currentName: z.string().trim().min(1).max(300), name: z.string().trim().min(1).max(80) })
  .strict();
export type StudioDesignPageRenameInput = z.infer<typeof studioDesignPageRenameInputSchema>;

/**
 * Deletes one drawn page from open-pencil. `pageId` is the open-pencil node id, so the exact page is named rather
 * than a screen matched by name: two screens can reduce to the same loose key, and only one page may be deleted.
 */
export const studioDesignPageDeleteInputSchema = z
  .object({ projectId: z.string().min(1), pageId: z.string().min(1).max(300) })
  .strict();
export type StudioDesignPageDeleteInput = z.infer<typeof studioDesignPageDeleteInputSchema>;

/** What one design-build step answers with: whether the model's turn against open-pencil's tools finished. The
 * screen itself is not re-read here — the caller pulls the design afterward to see what actually landed. */
export const studioDesignBuildStepResultSchema = z
  .object({
    status: z.enum(['completed', 'failed']),
    output: z.string(),
    error: z.string().optional(),
    costUsd: z.number().nonnegative().optional(),
  })
  .strict();
export type StudioDesignBuildStepResult = z.infer<typeof studioDesignBuildStepResultSchema>;

/** A stable, readable card id from the draft's key, so a regenerated board keeps the same ids and their work. */
export function cardIdFromKey(key: string): string {
  const slug = key.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return slug || 'card';
}

/** Resolves the draft's key-based dependencies into card ids and fills in the artifact needs. */
export function cardsFromDraft(draft: StudioBoardDraft, at: string): BoardCard[] {
  const idByKey = new Map(draft.cards.map((item) => [item.key, cardIdFromKey(item.key)]));
  const seen = new Set<string>();
  return draft.cards.flatMap((item) => {
    let id = idByKey.get(item.key) ?? cardIdFromKey(item.key);
    // Two drafts whose keys slug to the same id would otherwise collide; the second gets a suffix.
    let suffix = 2;
    while (seen.has(id)) id = `${cardIdFromKey(item.key)}-${suffix++}`;
    seen.add(id);
    return [
      boardCardSchema.parse({
        id,
        title: item.title,
        kind: item.kind,
        story: item.story,
        acceptance: item.acceptance,
        route: item.route,
        needsArtifacts: defaultNeeds(item.kind),
        dependsOn: item.dependsOnKeys.map((key) => idByKey.get(key) ?? cardIdFromKey(key)).filter((dependency) => dependency !== id),
        status: 'backlog',
        createdAt: at,
        updatedAt: at,
      }),
    ];
  });
}
