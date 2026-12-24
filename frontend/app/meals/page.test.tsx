import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import MealsPage from './page';

vi.mock('@/components/ui/PageHeader', () => ({ default: () => null }));

const potatoes = 'Knusprige britische Ofenkartoffeln';
function recipe(id: string, date: string, recipeName: string) {
  return {
    id, date, recipeName, slot: 'Dinner', sortOrder: 0, version: 1,
    recipeId: id, recipeImage: null, imageUrl: null, servings: 4, calories: 500,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(new Date(2026, 11, 12, 12));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function respond(byDate: Record<string, unknown>) {
  const fetchMock = vi.fn().mockResolvedValue({ json: async () => ({ byDate }) });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

it.each(['2026-12-12', '2026-12-13'])('shows every Dinner entry in separate rows on %s only', async date => {
  const nextDate = date === '2026-12-12' ? '2026-12-13' : '2026-12-14';
  const fetchMock = respond({
    [date]: { Dinner: [recipe('potatoes', date, potatoes), recipe('souvlaki', date, 'Souvlaki')] },
    [nextDate]: { Dinner: [recipe('soup', nextDate, 'Suppe vom Folgetag')] },
  });
  render(<MealsPage />);
  const secondName = await screen.findByText('Souvlaki');
  const secondRow = secondName.parentElement!.parentElement!;
  const rows = secondRow.parentElement!;
  const firstName = within(rows).getByText(potatoes);
  expect(firstName.parentElement!.parentElement).not.toBe(secondRow);
  expect(firstName.compareDocumentPosition(secondName) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(rows.parentElement!).queryByText('Suppe vom Folgetag')).toBeNull();
  expect(screen.getByText('Suppe vom Folgetag')).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/api\/widgets\/meals\?range=month$/));
});

it('keeps a single dish and unplanned days unchanged', async () => {
  respond({
    '2026-12-13': { Dinner: [recipe('single', '2026-12-13', 'Einzelnes Gericht')] },
    '2026-12-14': {},
  });
  render(<MealsPage />);
  expect(await screen.findByText('Einzelnes Gericht')).toBeTruthy();
  expect(screen.getByText('Kein Eintrag für heute')).toBeTruthy();
  expect(screen.getByText('Weiterer Slot')).toBeTruthy();
  expect(screen.getAllByText('Nicht geplant')).toHaveLength(2);
});

it('keeps the empty plan message', async () => {
  respond({});
  render(<MealsPage />);
  expect(await screen.findByText('Kein Essensplan verfügbar')).toBeTruthy();
});

const today = '2026-12-12';
function fullDay() {
  return {
    Breakfast: [{ ...recipe('breakfast', today, 'Porridge'), slot: 'Breakfast', imageUrl: '/test/porridge.jpg' }],
    Lunch: [{ ...recipe('lunch', today, 'Pasta'), slot: 'Lunch', imageUrl: '/test/pasta.jpg' }],
    Dinner: [
      { ...recipe('potatoes', today, potatoes), imageUrl: '/test/potatoes.jpg' },
      { ...recipe('souvlaki', today, 'Souvlaki'), imageUrl: '/test/souvlaki.jpg' },
    ],
  };
}

function highlightedMeal() {
  return within(screen.getByRole('region', { name: 'Heute' }))
    .getAllByRole('region').find(region => region.getAttribute('aria-current') === 'true');
}

it.each([
  [0, 0, 'Frühstück'], [9, 59, 'Frühstück'], [10, 0, 'Mittagessen'],
  [13, 59, 'Mittagessen'], [14, 0, 'Abendessen'], [20, 0, 'Abendessen'], [23, 59, 'Abendessen'],
])('highlights the next planned meal at local %s:%s', async (hours, minutes, expected) => {
  vi.setSystemTime(new Date(2026, 11, 12, Number(hours), Number(minutes)));
  respond({ [today]: fullDay(), '2026-12-13': { Dinner: [recipe('tomorrow', '2026-12-13', 'Morgen')] } });
  render(<MealsPage />);
  await screen.findByText('Souvlaki');
  expect(highlightedMeal()?.getAttribute('aria-label')).toBe(expected);
  const card = screen.getByRole('region', { name: 'Heute' });
  expect(within(card).getAllByRole('heading', { level: 3 }).map(h => h.textContent))
    .toEqual(['Frühstück', 'Mittagessen', 'Abendessen']);
  expect(within(card).getAllByRole('article').map(row => row.getAttribute('aria-label')))
    .toEqual(['Porridge', 'Pasta', potatoes, 'Souvlaki']);
  expect(within(card).queryByText('Morgen')).toBeNull();
});

it('updates the highlight in the open page without fetching again', async () => {
  vi.setSystemTime(new Date(2026, 11, 12, 9, 59));
  const fetchMock = respond({ [today]: fullDay() });
  render(<MealsPage />);
  await screen.findByText('Porridge');
  expect(highlightedMeal()?.getAttribute('aria-label')).toBe('Frühstück');
  act(() => vi.advanceTimersByTime(60_000));
  expect(highlightedMeal()?.getAttribute('aria-label')).toBe('Mittagessen');
  act(() => vi.advanceTimersByTime(4 * 60 * 60_000));
  expect(highlightedMeal()?.getAttribute('aria-label')).toBe('Abendessen');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each([0, 12, 23])('highlights dinner when it is the only meal at %s:00', async hour => {
  vi.setSystemTime(new Date(2026, 11, 12, hour));
  respond({ [today]: { Dinner: fullDay().Dinner } });
  render(<MealsPage />);
  await screen.findByText('Souvlaki');
  expect(highlightedMeal()?.getAttribute('aria-label')).toBe('Abendessen');
  expect(within(screen.getByRole('region', { name: 'Heute' })).getAllByRole('heading', { level: 3 }))
    .toHaveLength(1);
});

it('keeps the last planned meal highlighted even when dinner is not planned', async () => {
  vi.setSystemTime(new Date(2026, 11, 12, 23));
  respond({ [today]: { Breakfast: fullDay().Breakfast, Lunch: fullDay().Lunch } });
  render(<MealsPage />);
  await screen.findByText('Pasta');
  expect(highlightedMeal()?.getAttribute('aria-label')).toBe('Mittagessen');
});

it('renders two separate large dinner images in recipe order', async () => {
  vi.setSystemTime(new Date(2026, 11, 12, 17));
  respond({ [today]: fullDay() });
  render(<MealsPage />);
  await screen.findByText('Souvlaki');
  const meal = screen.getByRole('region', { name: 'Abendessen' });
  const rows = within(meal).getAllByRole('article');
  expect(rows).toHaveLength(2);
  expect(within(rows[0]).getByRole('img', { name: potatoes }).getAttribute('src')).toBe('/test/potatoes.jpg');
  expect(within(rows[1]).getByRole('img', { name: 'Souvlaki' }).getAttribute('src')).toBe('/test/souvlaki.jpg');
  expect(rows[0].parentElement!.style.flexDirection).toBe('column');
  // Earlier meals retain their own thumbnail and name.
  expect(within(screen.getByRole('region', { name: 'Frühstück' })).getByRole('presentation').getAttribute('src'))
    .toBe('/test/porridge.jpg');
});

it('gives both dinner dishes their own compact thumbnail before dinner is highlighted', async () => {
  vi.setSystemTime(new Date(2026, 11, 12, 8));
  respond({ [today]: fullDay() });
  render(<MealsPage />);
  await screen.findByText('Souvlaki');
  const meal = screen.getByRole('region', { name: 'Abendessen' });
  expect(meal.getAttribute('aria-current')).toBeNull();
  const rows = within(meal).getAllByRole('article');
  expect(rows.map(row => row.getAttribute('aria-label'))).toEqual([potatoes, 'Souvlaki']);
  expect(rows.map(row => within(row).getByRole('presentation').getAttribute('src')))
    .toEqual(['/test/potatoes.jpg', '/test/souvlaki.jpg']);
  expect(rows.every(row => row.style.flexDirection === 'row')).toBe(true);
});

it('keeps every name visible when images are absent or fail independently', async () => {
  respond({ [today]: { Dinner: [...fullDay().Dinner, recipe('no-image', today, 'Ohne Bild')] } });
  render(<MealsPage />);
  await screen.findByText('Souvlaki');
  fireEvent.error(screen.getByRole('img', { name: potatoes }));
  expect(screen.getByText(potatoes)).toBeTruthy();
  expect(screen.getByText('Ohne Bild')).toBeTruthy();
  expect(screen.getByRole('img', { name: 'Souvlaki' })).toBeTruthy();
});

it('changes the date only at local midnight', async () => {
  vi.setSystemTime(new Date(2026, 11, 12, 23, 59));
  respond({ [today]: fullDay(), '2026-12-13': { Dinner: [recipe('tomorrow', '2026-12-13', 'Morgen')] } });
  render(<MealsPage />);
  await screen.findByText('Souvlaki');
  expect(within(screen.getByRole('region', { name: 'Heute' })).queryByText('Morgen')).toBeNull();
  act(() => vi.advanceTimersByTime(60_000));
  const card = screen.getByRole('region', { name: 'Heute' });
  expect(within(card).getByText('Morgen')).toBeTruthy();
  expect(within(card).queryByText('Souvlaki')).toBeNull();
});

// ── Free-text entries (Norish notes) ─────────────────────────────────────────
// Shape of the production entries of 25./26.12.2026.
function note(id: string, date: string, title: string, sortOrder: number) {
  return {
    id, date, slot: 'Dinner', sortOrder, version: 1, itemType: 'note', title,
    recipeId: null, recipeName: null, recipeImage: null, imageUrl: null, servings: null, calories: null,
  };
}
const piroggen = 'Piroggen mit Sauerkraut-Pilz-Füllung';
function christmasPlan() {
  return {
    '2026-12-25': { Dinner: [note('restaurant', '2026-12-25', 'Essen im Restaurant', 0)] },
    '2026-12-26': {
      Dinner: [
        { ...recipe('piroggen', '2026-12-26', piroggen), itemType: 'recipe', title: null, imageUrl: '/test/piroggen.jpg' },
        note('pommes', '2026-12-26', 'Pommes', 1),
        note('fisch', '2026-12-26', 'Fischstäbchen', 2),
      ],
    },
  };
}

it('shows a day with only a note as planned, with the cutlery symbol and no recipe data', async () => {
  vi.setSystemTime(new Date(2026, 11, 25, 17));
  respond(christmasPlan());
  render(<MealsPage />);
  const card = await screen.findByRole('region', { name: 'Heute' });
  const row = await within(card).findByRole('article', { name: 'Essen im Restaurant' });
  expect(within(card).getByText('Essen im Restaurant')).toBeTruthy();
  expect(highlightedMeal()?.getAttribute('aria-label')).toBe('Abendessen');
  expect(row.querySelector('[data-meal-note-icon]')).toBeTruthy();
  expect(row.querySelector('img')).toBeNull();
  expect(row.textContent).toBe('Essen im Restaurant');
  expect(screen.queryByText('Kein Eintrag für heute')).toBeNull();
});

it('keeps recipe and notes of one meal equal and in Norish order', async () => {
  vi.setSystemTime(new Date(2026, 11, 26, 8));
  respond(christmasPlan());
  render(<MealsPage />);
  const meal = await screen.findByRole('region', { name: 'Abendessen' });
  const rows = within(meal).getAllByRole('article');
  expect(rows.map(row => row.getAttribute('aria-label'))).toEqual([piroggen, 'Pommes', 'Fischstäbchen']);
  // Dinner is the only meal, so all three get the same highlighted layout.
  expect(rows.map(row => row.className)).toEqual(['today-highlighted', 'today-highlighted', 'today-highlighted']);
  expect(within(rows[0]).getByRole('img', { name: piroggen }).getAttribute('src')).toBe('/test/piroggen.jpg');
  expect(rows[0].textContent).toContain('4 Port. · 500 kcal');
  for (const row of rows.slice(1)) {
    expect(row.querySelector('[data-meal-note-icon]')).toBeTruthy();
    expect(row.querySelector('img')).toBeNull();
    expect(row.textContent).not.toMatch(/Port\.|kcal|–/);
  }
});

it('shows the highlighted note with a cutlery block instead of a recipe image', async () => {
  vi.setSystemTime(new Date(2026, 11, 26, 17));
  respond(christmasPlan());
  render(<MealsPage />);
  const meal = await screen.findByRole('region', { name: 'Abendessen' });
  expect(meal.getAttribute('aria-current')).toBe('true');
  const rows = within(meal).getAllByRole('article');
  expect(within(rows[0]).getByRole('img', { name: piroggen }).getAttribute('src')).toBe('/test/piroggen.jpg');
  expect(rows[1].querySelector('[data-meal-note-icon]')).toBeTruthy();
  expect(rows[1].querySelector('img')).toBeNull();
  expect(within(rows[1]).getByText('Pommes')).toBeTruthy();
});

it('lists a future day with only a note as planned in the day tiles', async () => {
  vi.setSystemTime(new Date(2026, 11, 24, 12));
  respond(christmasPlan());
  render(<MealsPage />);
  const name = await screen.findByText('Essen im Restaurant');
  const tile = name.closest('div[style*="border-radius: 16px"]') as HTMLElement;
  expect(within(tile).getByText('25. Dezember')).toBeTruthy();
  expect(tile.querySelector('[data-meal-note-icon]')).toBeTruthy();
  expect(within(tile).queryByText(/Port\.|kcal/)).toBeNull();
  // One entry fills the tile like a single recipe does; the day is not "unplanned".
  expect(within(tile).getAllByText('Nicht geplant')).toHaveLength(1);
  expect(within(tile).getByText('Weiterer Slot')).toBeTruthy();
  const next = screen.getByText('26. Dezember').closest('div[style*="border-radius: 16px"]') as HTMLElement;
  expect([...next.querySelectorAll('div[style*="Georgia"]')].map(n => n.textContent))
    .toEqual([piroggen, 'Pommes', 'Fischstäbchen']);
});

it('tightens a day tile from three entries on, with the meal label once per meal', async () => {
  vi.setSystemTime(new Date(2026, 11, 24, 12));
  respond(christmasPlan());
  render(<MealsPage />);
  await screen.findByText('Fischstäbchen');
  const full = document.querySelector('[data-day-tile="2026-12-26"]') as HTMLElement;
  expect(full.hasAttribute('data-compact')).toBe(true);
  const entries = [...full.querySelectorAll('[data-meal-entry]')];
  expect(entries.map(e => e.textContent)).toEqual([
    `Abend${piroggen}4 Port. · 500 kcal`, 'Pommes', 'Fischstäbchen',
  ]);
  const list = entries[0].parentElement as HTMLElement;
  expect(list.style.getPropertyValue('--today-thumb-size')).toBe('32px');
  expect(list.style.gap).toBe('4px');
  // A single entry keeps the previous tile.
  const single = document.querySelector('[data-day-tile="2026-12-25"]') as HTMLElement;
  expect(single.hasAttribute('data-compact')).toBe(false);
  expect(single.querySelector('[data-meal-entry]')!.textContent).toBe('AbendEssen im Restaurant');
  const singleList = single.querySelector('[data-meal-entry]')!.parentElement as HTMLElement;
  expect(singleList.style.getPropertyValue('--today-thumb-size')).toBe('');
  expect(singleList.style.gap).toBe('10px');
});

it('keeps two entries in a day tile unchanged, each with its meal label', async () => {
  respond({
    '2026-12-13': { Dinner: [recipe('a', '2026-12-13', 'Flammkuchen'), recipe('b', '2026-12-13', 'Salat')] },
  });
  render(<MealsPage />);
  await screen.findByText('Salat');
  const tile = document.querySelector('[data-day-tile="2026-12-13"]') as HTMLElement;
  expect(tile.hasAttribute('data-compact')).toBe(false);
  expect([...tile.querySelectorAll('[data-meal-entry]')].map(e => e.textContent)).toEqual([
    'AbendFlammkuchen4 Port. · 500 kcal', 'AbendSalat4 Port. · 500 kcal',
  ]);
});
