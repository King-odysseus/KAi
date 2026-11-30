import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createDefaultSettings, type ProjectReport, type ProjectStart, type ProjectView } from '@kai/contracts';
import { ProjectPanel } from '../apps/desktop/src/renderer/src/components/ProjectPanel';
import { moveFeature, parseProjectAmount, startDisabledReason, type EditableFeature } from '../apps/desktop/src/renderer/src/components/project-panel';

const view = (features: ProjectView['plan']['features'] = []): ProjectView => ({
  plan: { schemaVersion: 1, projectId: 'p', features, updatedAt: 'now' }, budget: null, questions: [], run: null,
  spend: { limitUsd: null, spentUsd: 0, leftUsd: null, since: 'now' },
});
const folder: ProjectStart = { state: 'ready', note: null, willCommit: [], moreFiles: 0, leftOut: [] };
const settings = createDefaultSettings();

describe('project panel helpers', () => {
  it('accepts a blank limit as no limit and rejects invalid or negative amounts', () => {
    expect(parseProjectAmount('')).toBeNull();
    expect(parseProjectAmount(' 2.5 ')).toBe(2.5);
    expect(parseProjectAmount('-1')).toBeUndefined();
    expect(parseProjectAmount('no')).toBeUndefined();
  });

  it('moves features within the list only', () => {
    expect(moveFeature(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c']);
    expect(moveFeature(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
  });

  it('explains why a project cannot start', () => {
    const planned = [{ id: 'feature_one', title: 'One', summary: '', dependsOn: [] }] as EditableFeature[];
    expect(startDisabledReason(view(), folder, [], false)).toBe('There is nothing to build.');
    expect(startDisabledReason(view(), null, planned, false)).toBe('Set up the folder first.');
    expect(startDisabledReason(view(), folder, planned, true)).toBe('Save or discard the list first.');
    expect(startDisabledReason(view(), folder, planned, false)).toBeNull();
  });
});

describe('ProjectPanel', () => {
  it('renders the folder, feature draft, budget and run controls in order', () => {
    const html = renderToStaticMarkup(createElement(ProjectPanel, {
      view: view(), report: null,
      folder: { state: 'no-git', note: null, willCommit: ['src/main.ts'], moreFiles: 2, leftOut: ['.env'] },
      busy: false, drafting: false, settings, choices: [], models: { mode: 'own', cloud: null },
      onModels: vi.fn(), onDraft: vi.fn(), onSaveFeatures: vi.fn(), onBudget: vi.fn(), onStart: vi.fn(),
      onStop: vi.fn(), onAnswer: vi.fn(), onPrepareFolder: vi.fn(),
    }));
    expect(html.indexOf('This folder needs a first saved version')).toBeLessThan(html.indexOf('Describe the whole app'));
    expect(html).toContain('Set up this folder');
    expect(html).toContain('and 2 more');
    expect(html).toContain('.env');
    expect(html).toContain('Draft the features');
    expect(html).toContain('aria-label="Enhance prompt"');
    expect(html).toContain('No limit');
    expect(html).toContain('Ask me at each feature');
  });

  it('hides duplicate report questions', () => {
    const report = { runId: 'run1', projectId: 'p', startedAt: null, finishedAt: null, stopReason: null, features: [], questions: [{ id: 'q' }], spentUsd: 0, limitUsd: null, next: [] } as unknown as ProjectReport;
    const html = renderToStaticMarkup(createElement(ProjectPanel, {
      view: view(), report, folder, busy: false, drafting: false, settings, choices: [], models: { mode: 'own', cloud: null },
      onModels: vi.fn(), onDraft: vi.fn(), onSaveFeatures: vi.fn(), onBudget: vi.fn(), onStart: vi.fn(),
      onStop: vi.fn(), onAnswer: vi.fn(), onPrepareFolder: vi.fn(),
    }));
    expect(html).toContain('Project report');
    expect(html).not.toContain('Questions waiting');
  });
});
