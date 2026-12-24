/**
 * The model picker's own memory (U1): the models you starred and the last five you used. It lives in this window's
 * storage, not in settings, because it only orders a list; losing it changes nothing about a run.
 */
import type { OptionMenuOption } from './components/ui/OptionMenu';

export interface ModelPicks {
  favorites: string[];
  recent: string[];
}

export const MODEL_PICKS_KEY = 'kai.modelPicks.v1';
export const RECENT_MODELS = 5;

export function readModelPicks(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): ModelPicks {
  try {
    const parsed = JSON.parse(storage?.getItem(MODEL_PICKS_KEY) ?? 'null') as Partial<ModelPicks> | null;
    const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length > 0) : []);
    return { favorites: strings(parsed?.favorites), recent: strings(parsed?.recent).slice(0, RECENT_MODELS) };
  } catch {
    return { favorites: [], recent: [] };
  }
}

export function saveModelPicks(picks: ModelPicks, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): void {
  try { storage?.setItem(MODEL_PICKS_KEY, JSON.stringify(picks)); } catch { /* a full or blocked store only loses the ordering */ }
}

export function toggleFavorite(picks: ModelPicks, model: string): ModelPicks {
  return picks.favorites.includes(model)
    ? { ...picks, favorites: picks.favorites.filter((item) => item !== model) }
    : { ...picks, favorites: [...picks.favorites, model] };
}

export function noteRecent(picks: ModelPicks, model: string): ModelPicks {
  if (!model) return picks;
  return { ...picks, recent: [model, ...picks.recent.filter((item) => item !== model)].slice(0, RECENT_MODELS) };
}

const TIER_WORDS = { strong: 'strong', capable: 'capable', weak: 'light' } as const;

/**
 * Starred models first, then recent ones, then everything else in its own groups. Choices that are not models (the
 * default, "Other model…") keep their places at the ends. Each model gets its level as quiet text when one is known.
 */
export function arrangeModelOptions<T extends string>(
  options: readonly OptionMenuOption<T>[],
  picks: ModelPicks,
  tiers: ReadonlyMap<string, keyof typeof TIER_WORDS> = new Map(),
  isModel: (value: T) => boolean = (value) => value.length > 0,
): OptionMenuOption<T>[] {
  const withMeta = (option: OptionMenuOption<T>): OptionMenuOption<T> => {
    const tier = tiers.get(option.value);
    return tier ? { ...option, meta: TIER_WORDS[tier] } : option;
  };
  const head: OptionMenuOption<T>[] = [];
  const tail: OptionMenuOption<T>[] = [];
  const models: OptionMenuOption<T>[] = [];
  let seenModel = false;
  for (const option of options) {
    if (isModel(option.value)) { seenModel = true; models.push(withMeta(option)); }
    else (seenModel ? tail : head).push(option);
  }
  const byValue = new Map(models.map((option) => [option.value as string, option]));
  const favorites = picks.favorites.flatMap((model) => (byValue.has(model) ? [{ ...byValue.get(model)!, group: 'Favorites' }] : []));
  const starred = new Set(favorites.map((option) => option.value as string));
  const recent = picks.recent.filter((model) => !starred.has(model)).flatMap((model) => (byValue.has(model) ? [{ ...byValue.get(model)!, group: 'Recent' }] : []));
  const lifted = new Set([...starred, ...recent.map((option) => option.value as string)]);
  const rest = models.filter((option) => !lifted.has(option.value)).map((option) => (lifted.size > 0 && !option.group ? { ...option, group: 'All models' } : option));
  return [...head, ...favorites, ...recent, ...rest, ...tail];
}
