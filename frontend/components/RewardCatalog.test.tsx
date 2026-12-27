import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RewardCatalog } from './RewardCatalog';
import { PersonalGoal } from './FamilyShop';
import { childScanTarget } from '@/hooks/nfcProfileSwitch';
afterEach(cleanup);

it('read-only catalog displays all four categories and never an action to spend', () => {
  render(<RewardCatalog offers={[
    { id: 'persoenlich-08', group: 'persoenlich', title: '3D-Druck', price: 40 },
    { id: 'gemeinsam-01', group: 'gemeinsam', title: 'Hörspiel', price: 15 },
    { id: 'kino-02', group: 'kino', title: 'Popcorn', price: 10 },
    { id: 'sparziel-01', group: 'sparziel', title: 'Waffelparty', price: 50 },
  ]}/>);
  for (const name of ['Für mich', 'Für alle', 'Familienkino', 'Gemeinsame Sparziele'])
    expect(screen.getByRole('region', { name })).toBeTruthy();
  expect(screen.getByText('3D-Druck')).toBeTruthy();
  expect(screen.queryAllByRole('button')).toHaveLength(0);
});

it('personal goal follows free balance and submits only an explicit redemption request', () => {
  const goal = { id: 'personal-goal', group: 'individual', title: 'Großer Druck', price: 40,
    key: 'goal-1', stage: 'open', paid: 0, detail: '' };
  const send = vi.fn();
  const ui = render(<PersonalGoal goal={goal} free={18} send={send}/>);
  expect(screen.getByText('18 / 40 Punkte')).toBeTruthy();
  expect(screen.getByText('Noch 22')).toBeTruthy();
  const button = () => screen.getByRole('button', { name: 'Einlösung anfragen' }) as HTMLButtonElement;
  expect(button().disabled).toBe(true);
  ui.rerender(<PersonalGoal goal={goal} free={10} send={send}/>);
  expect(screen.getByText('10 / 40 Punkte')).toBeTruthy();
  ui.rerender(<PersonalGoal goal={goal} free={50} send={send}/>);
  expect(screen.getByText('Ziel erreicht!')).toBeTruthy();
  expect(button().disabled).toBe(false);
  fireEvent.click(button());
  expect(send).toHaveBeenCalledWith('personalGoalRedeem', { key: 'goal-1' });
  ui.rerender(<PersonalGoal goal={{ ...goal, paid: 40 }} free={10} send={send}/>);
  expect(screen.getByText('Einlösung angefragt')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});
it('unconfirmed proposal has no progress or redemption action', () => {
  render(<PersonalGoal goal={{ id: 'personal-goal', group: 'individual', title: 'Wunsch', price: 0, key: '1', stage: 'proposed', paid: 0, detail: '' }} free={99} send={vi.fn()}/>);
  expect(screen.getByText('Deine Eltern prüfen deinen Wunsch.')).toBeTruthy();
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it('only a distinct valid child scan causes navigation, never a parent confirmation', () => {
  const scan = (id: unknown, role = 'child') => ({ user: { id, role } });
  expect(childScanTarget(scan('b'), 'a')).toBe('b');
  expect(childScanTarget(scan('a'), 'a')).toBeUndefined();
  expect(childScanTarget(scan('p', 'parent'), 'a')).toBeUndefined();
  expect(childScanTarget(scan('a?x=1'), 'b')).toBeUndefined();
  expect(childScanTarget(scan(123))).toBeUndefined();
  expect(childScanTarget(null)).toBeUndefined();
});
