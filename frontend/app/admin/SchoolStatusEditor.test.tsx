import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import SchoolStatusEditor from './SchoolStatusEditor';

afterEach(cleanup);

it('lets parents record a planned school start even if the date is not known', async () => {
  const save = vi.fn(async () => {});
  render(<SchoolStatusEditor name="Kind" profile={null} visible onSave={save} />);
  fireEvent.click(screen.getByRole('button', { name: 'Schulstatus für Kind ändern' }));
  fireEvent.change(screen.getByLabelText('Schulstatus für Kind'), { target: { value: 'planned' } });
  fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ status: 'planned', start: null }));
  await screen.findByRole('button', { name: 'Schulstatus für Kind ändern' });
});

it('keeps entered dates available for a retry when saving fails', async () => {
  const save = vi.fn(async () => { throw new Error('Nicht gespeichert'); });
  render(<SchoolStatusEditor name="Kind" profile={{ status:'not-school', start:null }} visible={false} onSave={save} />);
  fireEvent.click(screen.getByRole('button', { name: 'Schulstatus für Kind ändern' }));
  fireEvent.change(screen.getByLabelText('Schulstatus für Kind'), { target: { value: 'planned' } });
  fireEvent.change(screen.getByLabelText(/Schulbeginn \(optional\)/), { target: { value: '2028-08-21' } });
  fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
  await screen.findByRole('alert');
  expect(save).toHaveBeenCalledWith({ status: 'planned', start: '2028-08-21' });
  expect((screen.getByLabelText(/Schulbeginn \(optional\)/) as HTMLInputElement).value).toBe('2028-08-21');
});
