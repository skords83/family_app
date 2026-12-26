// Shared bits for planned meals from Norish: recipes and free-text notes.
import { Utensils } from 'lucide-react';

export type MealItemType = 'recipe' | 'note';

export interface MealEntry {
  /** Missing in data cached before notes were supported: those are recipes. */
  itemType?: MealItemType;
  /** Text of a note. */
  title?: string | null;
  recipeName: string | null;
}

export function isNote(item: MealEntry): boolean {
  return item.itemType === 'note';
}

/** What the entry is called: the note text, or the recipe name. */
export function mealName(item: MealEntry): string {
  return (isNote(item) ? item.title : item.recipeName)?.trim() || '–';
}

/** Neutral background and colour for a note's cutlery symbol. */
export const NOTE_ICON_BG = 'var(--family-surface2)';
export const NOTE_ICON_COLOR = 'var(--family-text3)';

/** Neutral knife-and-fork symbol shown in place of a recipe image. */
export function NoteIcon({ size }: { size: number }) {
  return <Utensils data-meal-note-icon="" aria-hidden="true" size={size} strokeWidth={1.75} />;
}
