import type { z } from 'zod';

/**
 * Puts a model's JSON right before it is judged: harmless differences in form must never cost a whole good answer.
 *
 * Models write `null` for a field they do not use, "approved" for "approve", one string where a list was asked for, or
 * a sentence a little over a limit. None of that changes what they said. This walks the schema beside the value and
 * mends exactly those things; what it cannot mend is left for the schema to refuse. An optional field that still does
 * not fit is dropped, because a field nobody had to send cannot be the reason an answer is lost.
 *
 * Only for a model's reply. A person's data or the app's own files still go to the strict schemas untouched.
 */
type Def = { typeName?: string } & Record<string, unknown>;

const defOf = (schema: z.ZodTypeAny): Def => schema._def as unknown as Def;

export function repairReply(schema: z.ZodTypeAny, value: unknown): unknown {
  const def = defOf(schema);
  switch (def.typeName) {
    case 'ZodOptional':
    case 'ZodDefault': {
      if (value === null || value === undefined) return undefined;
      const inner = def.innerType as z.ZodTypeAny;
      const repaired = repairReply(inner, value);
      return fits(inner, repaired) ? repaired : undefined;
    }
    case 'ZodNullable':
      return value === null ? null : repairReply(def.innerType as z.ZodTypeAny, value);
    case 'ZodEffects':
      return repairReply(def.schema as z.ZodTypeAny, value);
    case 'ZodObject': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
      const shape = (schema as z.AnyZodObject).shape as Record<string, z.ZodTypeAny>;
      const source = value as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      // Keys the schema does not know are dropped here, as `lenient` does.
      for (const [key, field] of Object.entries(shape)) {
        const repaired = repairReply(field, source[key]);
        if (repaired !== undefined) out[key] = repaired;
      }
      return out;
    }
    case 'ZodArray': {
      if (value === null || value === undefined) return value;
      const item = def.type as z.ZodTypeAny;
      const list = (Array.isArray(value) ? value : [value])
        .map((entry) => repairReply(item, entry))
        .filter((entry) => fits(item, entry));
      const max = (def.maxLength as { value: number } | null | undefined)?.value;
      return max === undefined ? list : list.slice(0, max);
    }
    case 'ZodString': {
      const text = asText(value);
      if (text === null) return value;
      const max = (def.checks as Array<{ kind: string; value?: number }> | undefined)?.find((check) => check.kind === 'max')?.value;
      const trimmed = text.trim();
      return max !== undefined && trimmed.length > max ? `${trimmed.slice(0, max - 1).trimEnd()}…` : trimmed;
    }
    case 'ZodBoolean': {
      if (typeof value !== 'string') return value;
      if (/^(?:true|yes)$/i.test(value.trim())) return true;
      if (/^(?:false|no)$/i.test(value.trim())) return false;
      return value;
    }
    case 'ZodEnum': {
      if (typeof value !== 'string') return value;
      const said = value.trim().toLowerCase();
      // "approved" and "Revised" are the word itself, inflected.
      return (def.values as string[]).find((option) => said === option || said === `${option}d` || said === `${option}ed` || said === `${option}ned`) ?? value;
    }
    default:
      return value;
  }
}

function fits(schema: z.ZodTypeAny, value: unknown): boolean {
  return schema.safeParse(value).success;
}

/** A value as the sentence it stands for: a number, or a small object such as {"file": "a.ts", "fix": "..."}. */
function asText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value && typeof value === 'object') {
    const parts = Object.values(value).map(asText).filter((part): part is string => Boolean(part));
    return parts.length ? parts.join(': ') : null;
  }
  return null;
}
