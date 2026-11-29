import type { ProjectImportInput, Supervision } from '@kai/contracts';

const KEY = 'kai.projectImport';

/** What Studio or Crew asks the whole-project screen to pick up when it opens. */
export interface ProjectHandoff {
  /** The code project to build in. */
  projectId: string;
  /** Where to take features from, or null to open the screen only. */
  from: ProjectImportInput['from'] | null;
  supervision: Supervision;
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const session = (): Store | undefined => globalThis.sessionStorage;

export function leaveProjectHandoff(handoff: ProjectHandoff, store: Store | undefined = session()): void {
  store?.setItem(KEY, JSON.stringify(handoff));
}

/** The handoff meant for this project, left in place. */
export function peekProjectHandoff(projectId: string, store: Store | undefined = session()): ProjectHandoff | null {
  try {
    const value = JSON.parse(store?.getItem(KEY) ?? 'null') as ProjectHandoff | null;
    return value && value.projectId === projectId ? value : null;
  } catch {
    return null;
  }
}

/** The handoff meant for this project, taken once. */
export function takeProjectHandoff(projectId: string, store: Store | undefined = session()): ProjectHandoff | null {
  const found = peekProjectHandoff(projectId, store);
  if (found) store?.removeItem(KEY);
  return found;
}
