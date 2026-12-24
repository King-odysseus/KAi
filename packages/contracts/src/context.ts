import { z } from 'zod';

export const contextItemKindSchema = z.enum(['instructions', 'file', 'skill', 'memory', 'map', 'history']);
export const contextSectionKindSchema = z.enum(['instructions', 'files', 'skills', 'memories', 'map', 'history']);

export const contextPreviewItemSchema = z
  .object({
    kind: contextItemKindSchema,
    label: z.string().min(1),
    source: z.string().optional(),
    characters: z.number().int().nonnegative(),
    estimatedTokens: z.number().int().nonnegative(),
    truncated: z.boolean(),
  })
  .strict();

export const contextPreviewSectionSchema = z
  .object({
    kind: contextSectionKindSchema,
    label: z.string().min(1),
    items: z.array(contextPreviewItemSchema),
    characters: z.number().int().nonnegative(),
    estimatedTokens: z.number().int().nonnegative(),
    // Why the section looks the way it does, such as a recall that came back empty because the brain has no such project.
    note: z.string().optional(),
  })
  .strict();

export const contextPreviewSchema = z
  .object({
    totalCharacters: z.number().int().nonnegative(),
    estimatedTokens: z.number().int().nonnegative(),
    approximate: z.literal(true),
    sections: z.array(contextPreviewSectionSchema),
  })
  .strict();

export const contextPreviewInputSchema = z
  .object({
    projectId: z.string().min(1),
    conversationId: z.string().min(1).optional(),
  })
  .strict();

export const contextChipSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('file'), path: z.string().min(1).max(2_000) }).strict(),
  z
    .object({
      type: z.literal('selection'),
      path: z.string().min(1).max(2_000),
      startLine: z.number().int().min(1),
      endLine: z.number().int().min(1),
      content: z.string().max(100_000).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('terminal'),
      content: z.string().min(1).max(100_000),
    })
    .strict(),
  z.object({ type: z.literal('gitDiff'), stat: z.string().min(1).max(100_000) }).strict(),
  z
    .object({
      type: z.literal('memory'),
      query: z.string().min(1).max(2_000),
      summary: z.string().min(1).max(100_000),
    })
    .strict(),
  z
    .object({
      type: z.literal('image'),
      name: z.string().min(1).max(500),
      path: z.string().min(1).max(2_000),
      // Kept only for the lifetime of a submitted turn so the renderer can show
      // the same visual input in the conversation history.
      dataUrl: z.string().min(1).max(30_000_000).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('attachment'),
      name: z.string().min(1).max(500),
      path: z.string().min(1).max(2_000),
      /** Best-effort type from the browser; extraction also looks at the extension. */
      mimeType: z.string().min(1).max(200).optional(),
    })
    .strict(),
  /** A named reference (another folder or a repository) the model may read but not change (O6). */
  z
    .object({
      type: z.literal('reference'),
      name: z.string().min(1).max(40),
      description: z.string().max(300).optional(),
    })
    .strict(),
]);

/** A reference's name doubles as its path prefix, as in @docs/README.md, so it is kept to path-safe letters. */
export const REFERENCE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/;

export const referenceEntrySchema = z
  .object({
    name: z.string().regex(REFERENCE_NAME, 'Use letters, digits, dots, dashes or underscores'),
    /** A folder on this computer; a relative path is read from the project folder. */
    path: z.string().trim().min(1).max(2_000).optional(),
    /** A repository KAI clones (shallow) into its own data folder the first time it is listed. */
    gitUrl: z.string().trim().regex(/^(?:https:\/\/|ssh:\/\/|git@)[^\s]+$/, 'Use an https://, ssh:// or git@ address').max(2_000).optional(),
    description: z.string().trim().max(300).default(''),
  })
  .strict()
  .refine((entry) => Boolean(entry.path) !== Boolean(entry.gitUrl), 'Give a folder or a git address, not both');
export type ReferenceEntry = z.infer<typeof referenceEntrySchema>;

export interface ReferenceInfo {
  name: string;
  description: string;
  kind: 'folder' | 'git';
  /** The folder or address as written. */
  location: string;
  /** Where the project's own .kai/references.json or your settings named it. */
  source: 'project' | 'settings';
  /** The folder the model reads, once it exists. */
  root: string | null;
  /** Why it cannot be read yet, such as a clone that failed. */
  problem?: string;
}

export const referencesListInputSchema = z
  .object({
    projectId: z.string().min(1).optional(),
    /** Clone git references that are not on this computer yet. */
    prepare: z.boolean().optional(),
  })
  .strict();

export const contextSearchInputSchema = z
  .object({
    projectId: z.string().min(1),
    query: z.string().max(500),
  })
  .strict();

export const gitDiffStatResultSchema = z
  .object({
    stat: z.string(),
    error: z.string().optional(),
  })
  .strict();

export type ContextPreviewItem = z.infer<typeof contextPreviewItemSchema>;
export type ContextPreviewSection = z.infer<typeof contextPreviewSectionSchema>;
export type ContextPreview = z.infer<typeof contextPreviewSchema>;
export type ContextPreviewInput = z.infer<typeof contextPreviewInputSchema>;
export type ContextChip = z.infer<typeof contextChipSchema>;
export type ContextSearchInput = z.infer<typeof contextSearchInputSchema>;
export type GitDiffStatResult = z.infer<typeof gitDiffStatResultSchema>;
