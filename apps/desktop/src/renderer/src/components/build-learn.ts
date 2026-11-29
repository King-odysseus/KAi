export type BuildLearningStorage = Pick<Storage, 'getItem' | 'removeItem'>;

export function takeBuildLearning(storage: BuildLearningStorage): { draft: string | null; teach: boolean } {
  const draft = storage.getItem('kai.buildDraft');
  const teach = storage.getItem('kai.buildTeach') !== null;
  storage.removeItem('kai.buildDraft');
  storage.removeItem('kai.buildTeach');
  return { draft, teach };
}
