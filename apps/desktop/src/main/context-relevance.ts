const STOP_WORDS = new Set([
  'about', 'after', 'also', 'and', 'are', 'because', 'before', 'being', 'but', 'can', 'could', 'does', 'doing',
  'for', 'from', 'have', 'into', 'its', 'just', 'make', 'more', 'need', 'our', 'should', 'that', 'the', 'their',
  'them', 'then', 'there', 'these', 'this', 'those', 'with', 'will', 'would', 'you', 'your', 'project', 'file',
]);

function words(value: string): Set<string> {
  const pieces = value.match(/[A-Za-z0-9]+/g) ?? [];
  const split: string[] = [];
  for (const piece of pieces) {
    const expanded = piece.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/\s+/);
    for (const word of expanded) {
      const lower = word.toLowerCase();
      if (lower.length >= 3 && !STOP_WORDS.has(lower)) split.push(lower);
    }
  }
  return new Set(split);
}

/** Ranks project paths by how closely their names match the user's focus text. */
export function rankProjectContextFiles(text: string, files: readonly string[], limit = 6): string[] {
  const focusWords = words(text);
  if (focusWords.size === 0 || limit <= 0) return [];
  const lowerText = text.toLowerCase();
  const ranked = files.map((filePath) => {
    const basename = filePath.replace(/\\/g, '/').split('/').pop() ?? filePath;
    const baseTokens = words(basename);
    const directoryTokens = words(filePath.replace(/\\/g, '/').split('/').slice(0, -1).join('/'));
    let score = 0;
    for (const token of focusWords) {
      if (baseTokens.has(token)) score += 5;
      else if (directoryTokens.has(token)) score += 2;
    }
    if (basename.length >= 3 && lowerText.includes(basename.toLowerCase())) score += 20;
    return { filePath, score };
  });
  return ranked.filter((item) => item.score >= 2)
    .sort((left, right) => right.score - left.score || left.filePath.length - right.filePath.length || left.filePath.localeCompare(right.filePath))
    .slice(0, limit).map((item) => item.filePath);
}
