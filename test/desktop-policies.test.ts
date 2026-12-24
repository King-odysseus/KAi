import { describe, expect, it } from 'vitest';
import { createDefaultSettings, policyDenies, policyEntrySchema, policySettingsSchema, type PolicySettings } from '@kai/contracts';
import { DesktopProjectToolRuntime } from '../apps/desktop/src/main/project-tools';

const policies = (entries: PolicySettings['deny']): PolicySettings => ({ deny: entries });

describe('the policyDenies matcher', () => {
  it('matches an exact name and returns its note', () => {
    const match = policyDenies(policies([{ kind: 'tool', name: 'run_command', note: 'Too risky' }]), 'tool', 'run_command');
    expect(match).toEqual({ note: 'Too risky' });
    expect(policyDenies(policies([{ kind: 'tool', name: 'run_command' }]), 'tool', 'run_command')).toEqual({});
  });

  it('compares names case-insensitively', () => {
    expect(policyDenies(policies([{ kind: 'mcp', name: 'Playwright-Browser' }]), 'mcp', 'PLAYWRIGHT-BROWSER')).not.toBeNull();
    expect(policyDenies(policies([{ kind: 'mcp', name: 'playwright' }]), 'mcp', 'PLAYWRIGHT-BROWSER')).toBeNull();
    expect(policyDenies(policies([{ kind: 'tool', name: 'Run_Command' }]), 'tool', 'run_command')).not.toBeNull();
  });

  it('treats a trailing * as a prefix wildcard for tool, mcp and skill names', () => {
    const denied = policies([{ kind: 'tool', name: 'web_*' }]);
    expect(policyDenies(denied, 'tool', 'web_search')).not.toBeNull();
    expect(policyDenies(denied, 'tool', 'WEB_FETCH')).not.toBeNull();
    expect(policyDenies(denied, 'tool', 'web')).toBeNull();
    expect(policyDenies(denied, 'tool', 'fetch_web')).toBeNull();
    // A lone * is a prefix of everything.
    expect(policyDenies(policies([{ kind: 'skill', name: '*' }]), 'skill', 'anything')).not.toBeNull();
  });

  it('keeps the kinds apart', () => {
    const denied = policies([{ kind: 'tool', name: 'browser' }]);
    expect(policyDenies(denied, 'mcp', 'browser')).toBeNull();
    expect(policyDenies(denied, 'skill', 'browser')).toBeNull();
    expect(policyDenies(denied, 'provider', 'browser')).toBeNull();
    expect(policyDenies(denied, 'tool', 'browser')).not.toBeNull();
  });

  it('returns null for an empty list, undefined policies and a non-match', () => {
    expect(policyDenies(undefined, 'tool', 'run_command')).toBeNull();
    expect(policyDenies(policies([]), 'tool', 'run_command')).toBeNull();
    expect(policyDenies(policies([{ kind: 'provider', name: 'openai' }]), 'provider', 'anthropic')).toBeNull();
  });
});

describe('the policy schemas', () => {
  it('defaults to an empty deny list', () => {
    expect(createDefaultSettings().policies).toEqual({ deny: [] });
    expect(policySettingsSchema.safeParse({ deny: [] }).success).toBe(true);
  });

  it('rejects an empty or blank name and an unknown kind', () => {
    expect(policyEntrySchema.safeParse({ kind: 'tool', name: '' }).success).toBe(false);
    expect(policyEntrySchema.safeParse({ kind: 'tool', name: '   ' }).success).toBe(false);
    expect(policyEntrySchema.safeParse({ kind: 'command', name: 'run' }).success).toBe(false);
  });

  it('trims names and notes, and caps their length', () => {
    const parsed = policyEntrySchema.parse({ kind: 'tool', name: '  web_*  ', note: ' because ' });
    expect(parsed).toEqual({ kind: 'tool', name: 'web_*', note: 'because' });
    expect(policyEntrySchema.safeParse({ kind: 'tool', name: 'a'.repeat(201) }).success).toBe(false);
    expect(policyEntrySchema.safeParse({ kind: 'tool', name: 'x', note: 'n'.repeat(301) }).success).toBe(false);
  });

  it('caps the list at 100 entries', () => {
    const deny = Array.from({ length: 100 }, (_, index) => ({ kind: 'tool' as const, name: `tool_${index}` }));
    expect(policySettingsSchema.safeParse({ deny }).success).toBe(true);
    expect(policySettingsSchema.safeParse({ deny: [...deny, { kind: 'tool', name: 'one_more' }] }).success).toBe(false);
  });
});

describe('the project tool runtime obeys policies', () => {
  const runtime = () => new DesktopProjectToolRuntime(process.cwd());

  it('denies a policy-named tool before any other rule, with the note when there is one', () => {
    const plain = runtime();
    plain.policies = { deny: [{ kind: 'tool', name: 'run_command' }] };
    expect(plain.policy('run_command', 'full')).toMatchObject({ decision: 'deny', reason: 'Your policies forbid the tool run_command.' });
    const noted = runtime();
    noted.policies = { deny: [{ kind: 'tool', name: 'run_command', note: 'Not on this machine' }] };
    expect(noted.policy('run_command', 'full')).toMatchObject({ decision: 'deny', reason: 'Your policies forbid the tool run_command: Not on this machine.' });
  });

  it('leaves a denied tool out of the offered definitions', () => {
    const denied = runtime();
    denied.policies = { deny: [{ kind: 'tool', name: 'run_command' }] };
    const names = denied.toolDefinitions().map((definition) => (definition as { name: string }).name);
    expect(names).not.toContain('run_command');
    expect(names).toContain('read_file');
  });

  it('still allows a tool the policies do not name', () => {
    const allowed = runtime();
    allowed.policies = { deny: [{ kind: 'tool', name: 'run_command' }] };
    expect(allowed.policy('run_command', 'plan')).toMatchObject({ decision: 'deny' });
    expect(allowed.policy('read_file', 'plan')).toMatchObject({ decision: 'allow' });
    expect(allowed.policy('write_file', 'full')).toMatchObject({ decision: 'allow' });
    expect(allowed.policy('run_command', 'plan').decision).not.toBe('allow');
  });

  it('denies even in Full access, because a policy overrides every access mode', () => {
    const strict = runtime();
    strict.policies = { deny: [{ kind: 'tool', name: 'write_file' }] };
    for (const mode of ['plan', 'ask', 'autoEdit', 'full'] as const) {
      expect(strict.policy('write_file', mode)).toMatchObject({ decision: 'deny' });
    }
  });
});