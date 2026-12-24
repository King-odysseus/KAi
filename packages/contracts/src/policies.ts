import { z } from 'zod';

/**
 * One "never use" entry (O8). For `tool`, `mcp` and `skill`, a name ending in `*` matches any name with that
 * prefix, so `web_*` forbids `web_search` and `web_fetch` with one line. Names are compared case-insensitively.
 */
export const policyEntrySchema = z
  .object({
    kind: z.enum(['provider', 'mcp', 'tool', 'skill']),
    name: z.string().trim().min(1).max(200),
    /** A short reason kept with the entry and shown when the policy refuses something. */
    note: z.string().trim().max(300).optional(),
  })
  .strict();
export type PolicyEntry = z.infer<typeof policyEntrySchema>;

/** The deny-only policy list. A policy only ever forbids; it never asks, and it overrides every access mode. */
export const policySettingsSchema = z
  .object({
    deny: z.array(policyEntrySchema).max(100),
  })
  .strict();
export type PolicySettings = z.infer<typeof policySettingsSchema>;

export function createDefaultPolicies(): PolicySettings {
  return { deny: [] };
}

/**
 * The one matcher every enforcement point reuses: the first `deny` entry of this kind that forbids `name`, or null.
 * A trailing `*` in an entry name is a prefix wildcard; every other comparison is exact and case-insensitive.
 */
export function policyDenies(policies: PolicySettings | undefined, kind: PolicyEntry['kind'], name: string): { note?: string } | null {
  for (const entry of policies?.deny ?? []) {
    if (entry.kind !== kind) continue;
    if (entry.name.endsWith('*')) {
      if (name.toLowerCase().startsWith(entry.name.slice(0, -1).toLowerCase())) return { ...(entry.note ? { note: entry.note } : {}) };
    } else if (entry.name.toLowerCase() === name.toLowerCase()) {
      return { ...(entry.note ? { note: entry.note } : {}) };
    }
  }
  return null;
}