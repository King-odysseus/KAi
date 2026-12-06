import { describe, expect, it } from 'vitest';
import { argumentsForHistory, describeArguments, rawArgumentsText } from '../apps/desktop/src/main/tool-arguments';

describe('tool argument text', () => {
  it('keeps strings byte-identical, including whitespace', () => {
    const value = '  { "x": 1 }\n';
    expect(rawArgumentsText(value)).toBe(value);
    expect(argumentsForHistory(value)).toBe(value);
  });
  it('serializes object and array arguments as JSON text', () => {
    expect(rawArgumentsText({ x: 1 })).toBe('{"x":1}');
    expect(rawArgumentsText(['a', 2])).toBe('["a",2]');
  });
  it('returns empty text for null, undefined, and primitives', () => {
    for (const value of [null, undefined, 3, true]) expect(rawArgumentsText(value)).toBe('');
  });
  it('describes each supported value type', () => {
    expect(describeArguments('abc')).toEqual({ type: 'string', length: 3, empty: false });
    expect(describeArguments({ x: 1 })).toEqual({ type: 'object', length: 7, empty: false });
    expect(describeArguments([])).toEqual({ type: 'array', length: 2, empty: false });
    expect(describeArguments(null)).toEqual({ type: 'null', length: 0, empty: true });
    expect(describeArguments(undefined)).toEqual({ type: 'undefined', length: 0, empty: true });
    expect(describeArguments(1).type).toBe('number');
  });
  it('uses {} only for blank history text', () => {
    expect(argumentsForHistory('  \n')).toBe('{}');
    expect(argumentsForHistory('{ }')).toBe('{ }');
  });
});
