import { describe, expect, it } from 'vitest';
import { ARTIFACT_KINDS } from '@kai/contracts';
import { artifactExportFilename, labelForKind, renderArtifactsMarkdown } from '../apps/desktop/src/main/artifact-export';

describe('artifact export', () => {
  it('turns a kind into a heading, upper-casing the first character only', () => {
    expect(labelForKind('style-guide')).toBe('Style guide');
    expect(labelForKind('prd')).toBe('Prd');
  });

  it('renders the title first, then one trimmed section per written kind', () => {
    const doc = renderArtifactsMarkdown('Demo', { prd: 'The product.', 'style-guide': '  Blue.  ' });
    expect(doc.startsWith('# Demo')).toBe(true);
    expect(doc).toContain('## Prd');
    expect(doc).toContain('## Style guide');
    expect(doc).toContain('The product.');
    expect(doc).toContain('Blue.');
    expect(doc).not.toContain('  Blue.');
  });

  it('keeps the sections in ARTIFACT_KINDS order', () => {
    const doc = renderArtifactsMarkdown('Demo', { 'style-guide': 'Blue.', prd: 'The product.' });
    const prdIndex = doc.indexOf('## Prd');
    const styleIndex = doc.indexOf('## Style guide');
    expect(prdIndex).toBeLessThan(styleIndex);
    expect(ARTIFACT_KINDS.indexOf('prd')).toBeLessThan(ARTIFACT_KINDS.indexOf('style-guide'));
  });

  it('says so when nothing has been written yet', () => {
    const doc = renderArtifactsMarkdown('Demo', {});
    expect(doc.startsWith('# Demo')).toBe(true);
    expect(doc).toContain('_No artifacts have been written yet._');
  });

  it('skips a kind whose text is empty or whitespace', () => {
    const doc = renderArtifactsMarkdown('Demo', { prd: '', 'style-guide': '   ', tokens: 'Real.' });
    expect(doc).not.toContain('## Prd');
    expect(doc).not.toContain('## Style guide');
    expect(doc).toContain('## Tokens');
    expect(doc).not.toContain('_No artifacts have been written yet._');
  });

  it('builds a safe default filename from the title', () => {
    expect(artifactExportFilename('My App')).toBe('my-app-artifacts.md');
    expect(artifactExportFilename('  !!! ')).toBe('project-artifacts.md');
  });
});