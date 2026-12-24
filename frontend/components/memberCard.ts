// Dashboard member cards are tinted with the member's own theme colour, so a
// changed colour carries over without a per-person table.

/** Opacity of the member colour over the card surface. */
export const MEMBER_TINT_PERCENT = 12;
/** Width of the solid colour strip on the card's left edge, in px. */
export const MEMBER_STRIP_WIDTH = 5;

/** The member colour at 12 % over the card surface token (follows a dark theme). */
export function memberCardBackground(color: string): string {
  return `color-mix(in srgb, ${color} ${MEMBER_TINT_PERCENT}%, var(--family-surface))`;
}
