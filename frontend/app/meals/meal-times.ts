// Local end times: at this minute, move on to the next planned meal.
// After the final planned meal, keep that meal highlighted until midnight.
export const DEFAULT_MEAL_END_MINUTES = {
  Breakfast: 10 * 60,
  Lunch: 14 * 60,
  Dinner: 20 * 60,
  Snack: 22 * 60,
} as const;

export function nextPlannedMeal<T extends keyof typeof DEFAULT_MEAL_END_MINUTES>(
  plannedSlots: T[],
  localMinutes: number,
): T | undefined {
  return plannedSlots.find(slot => localMinutes < DEFAULT_MEAL_END_MINUTES[slot])
    ?? plannedSlots[plannedSlots.length - 1];
}
