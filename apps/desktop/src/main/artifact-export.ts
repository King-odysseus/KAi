import { ARTIFACT_KINDS, type ArtifactKind } from '@kai/contracts';

/** Turns a kebab-case kind into a Markdown heading: 'style-guide' becomes 'Style guide'. */
export function labelForKind(kind: ArtifactKind): string {
  const spaced = kind.replace(/-/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Renders every written artifact as one Markdown document, in ARTIFACT_KINDS order. */
export function renderArtifactsMarkdown(title: string, texts: Partial<Record<ArtifactKind, string>>): string {
  const lines: string[] = [`# ${title}`];
  let written = 0;
  for (const kind of ARTIFACT_KINDS) {
    const text = texts[kind];
    if (typeof text !== 'string') continue;
    const trimmed = text.trim();
    if (!trimmed) continue;
    written += 1;
    lines.push('', `## ${labelForKind(kind)}`, '', trimmed);
  }
  if (!written) lines.push('', '_No artifacts have been written yet._');
  return `${lines.join('\n')}\n`;
}

/** A safe default filename for the export: lower-case, dashes, and always ending in '-artifacts.md'. */
export function artifactExportFilename(title: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${slug || 'project'}-artifacts.md`;
}