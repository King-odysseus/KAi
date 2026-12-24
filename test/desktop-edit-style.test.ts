import { describe, expect, it } from 'vitest';
import { editStyleFor } from '../apps/desktop/src/main/model-evidence';
import { orderEditTools, projectToolDefinitions } from '../apps/desktop/src/main/project-tools';

const names = (list: readonly unknown[]) => list.map((definition) => (definition as { name: string }).name);
const described = (list: readonly unknown[], name: string) => (list.find((definition) => (definition as { name: string }).name === name) as { description: string }).description;

describe('the edit style a model is steered to', () => {
  it('takes the tested style, else find-and-replace for weak models and patches for strong ones', () => {
    expect(editStyleFor({ tier: 'weak' })).toBe('replace');
    expect(editStyleFor({ tier: 'strong' })).toBe('patch');
    expect(editStyleFor({ tier: 'capable' })).toBeUndefined();
    expect(editStyleFor({ tier: 'weak', editStyle: 'patch' })).toBe('patch');
  });

  it('lists the preferred tool before the other and names it, keeping every tool and the rest of the order', () => {
    const before = names(projectToolDefinitions);
    for (const style of ['patch', 'replace'] as const) {
      const ordered = orderEditTools(projectToolDefinitions, style);
      expect([...names(ordered)].sort()).toEqual([...before].sort());
      const preferred = style === 'patch' ? 'apply_patch' : 'replace_in_file';
      const other = style === 'patch' ? 'replace_in_file' : 'apply_patch';
      expect(names(ordered).indexOf(preferred)).toBeLessThan(names(ordered).indexOf(other));
      expect(described(ordered, preferred)).toContain('works best for this model');
      expect(described(ordered, other)).not.toContain('works best for this model');
      const rest = (list: string[]) => list.filter((name) => name !== preferred);
      expect(rest(names(ordered))).toEqual(rest(before));
    }
  });

  it('changes nothing without a preference, and gives the same list every time', () => {
    expect(orderEditTools(projectToolDefinitions, undefined)).toBe(projectToolDefinitions);
    expect(JSON.stringify(orderEditTools(projectToolDefinitions, 'patch'))).toBe(JSON.stringify(orderEditTools(projectToolDefinitions, 'patch')));
  });
});
