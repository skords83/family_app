// Member colours are stored as `#rrggbb`. Several views append a two-digit
// alpha suffix (`${color}22`), so shorthand or named colours must never be
// saved: the input is normalised to the six-digit form before it is used.

const SIX = /^#[0-9a-f]{6}$/i;

/** True for the stored member-colour form `#rrggbb` (any case). */
export function isMemberColor(value: string): boolean {
  return SIX.test(value);
}

/**
 * Turns user input (`#9333EA`, `9333ea`, `#93e`) into `#rrggbb` in lower case,
 * or returns null when the input is not a hex colour.
 */
export function normalizeHexColor(input: string): string | null {
  const raw = input.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(raw)) {
    return ('#' + raw.split('').map((c) => c + c).join('')).toLowerCase();
  }
  if (/^[0-9a-f]{6}$/i.test(raw)) return ('#' + raw).toLowerCase();
  return null;
}
