import { describe, expect, it } from 'vitest';
import { memberCardBackground, MEMBER_STRIP_WIDTH } from './memberCard';

describe('memberCardBackground', () => {
  it('mixes the member colour at 12 % into the card surface', () => {
    expect(memberCardBackground('#9b59b6')).toBe('color-mix(in srgb, #9b59b6 12%, var(--family-surface))');
  });

  it('accepts any CSS colour, not only six-digit hex', () => {
    expect(memberCardBackground('rgb(236, 72, 153)')).toContain('rgb(236, 72, 153) 12%');
  });

  it('uses a 5 px strip', () => {
    expect(MEMBER_STRIP_WIDTH).toBe(5);
  });
});
