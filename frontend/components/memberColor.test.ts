import { describe, expect, it } from 'vitest';
import { isMemberColor, normalizeHexColor } from './memberColor';

describe('normalizeHexColor', () => {
  it('accepts six-digit values with or without hash and lowercases them', () => {
    expect(normalizeHexColor('#9333EA')).toBe('#9333ea');
    expect(normalizeHexColor('9333ea')).toBe('#9333ea');
    expect(normalizeHexColor('  #9333Ea ')).toBe('#9333ea');
  });

  it('expands three-digit shorthand so alpha suffixes keep working', () => {
    expect(normalizeHexColor('#F0A')).toBe('#ff00aa');
    expect(normalizeHexColor('abc')).toBe('#aabbcc');
  });

  it('rejects everything else', () => {
    for (const bad of ['', '#', '#12', '#1234', '#12345', '#1234567', '#gggggg', 'red', 'rgb(0,0,0)', '#9333ea22', '##9333ea']) {
      expect(normalizeHexColor(bad), bad).toBeNull();
    }
  });
});

describe('isMemberColor', () => {
  it('only accepts the stored #rrggbb form', () => {
    expect(isMemberColor('#e85d3a')).toBe(true);
    expect(isMemberColor('#E85D3A')).toBe(true);
    expect(isMemberColor('#abc')).toBe(false);
    expect(isMemberColor('e85d3a')).toBe(false);
  });
});
