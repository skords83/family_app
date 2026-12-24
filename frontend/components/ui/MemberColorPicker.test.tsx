import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import MemberColorPicker from './MemberColorPicker';

afterEach(cleanup);

const PRESETS = ['#e85d3a', '#4a9eed', '#5cb85c', '#9b59b6', '#f0a500', '#00bcd4', '#f59e0b', '#ec4899'];

function Harness({ initial, onValid }: { initial: string; onValid?: (v: boolean) => void }) {
  const [color, setColor] = useState(initial);
  return (
    <>
      <MemberColorPicker value={color} onChange={setColor} presets={PRESETS} onValidityChange={onValid} previewName="Lena" />
      <output data-testid="stored">{color}</output>
    </>
  );
}

const hex = () => screen.getByLabelText('HEX-Farbwert') as HTMLInputElement;
const native = () => screen.getByLabelText('Eigene Farbe wählen', { selector: 'input' }) as HTMLInputElement;
const stored = () => screen.getByTestId('stored').textContent;

it('keeps the eight quick-pick circles and syncs a pick into field and native picker', () => {
  render(<Harness initial="#e85d3a" />);
  expect(screen.getAllByRole('button', { name: /^Farbe #/ })).toHaveLength(8);
  fireEvent.click(screen.getByRole('button', { name: 'Farbe #9b59b6' }));
  expect(stored()).toBe('#9b59b6');
  expect(hex().value).toBe('#9b59b6');
  expect(native().value).toBe('#9b59b6');
  expect(screen.getByRole('button', { name: 'Farbe #9b59b6' }).getAttribute('aria-pressed')).toBe('true');
});

it('takes a custom colour from the native picker', () => {
  render(<Harness initial="#e85d3a" />);
  fireEvent.input(native(), { target: { value: '#123456' } });
  expect(stored()).toBe('#123456');
  expect(hex().value).toBe('#123456');
  expect(screen.getAllByRole('button', { name: /^Farbe #/ }).every((b) => b.getAttribute('aria-pressed') === 'false')).toBe(true);
});

it('stores a typed HEX value normalised and updates the preview tint and strip', () => {
  render(<Harness initial="#e85d3a" />);
  fireEvent.change(hex(), { target: { value: '#9333EA' } });
  expect(stored()).toBe('#9333ea');
  expect(native().value).toBe('#9333ea');
  expect(hex().value).toBe('#9333EA'); // what the user typed stays while editing
  const tile = screen.getByTestId('color-preview');
  expect(tile.getAttribute('style')).toContain('color-mix(in srgb, #9333ea 12%, var(--family-surface))');
  const strip = screen.getByTestId('color-preview-strip');
  expect(strip.style.width).toBe('5px');
  expect(strip.style.background).toBe('rgb(147, 51, 234)');
  fireEvent.blur(hex());
  expect(hex().value).toBe('#9333ea');
});

it('rejects invalid input without touching the stored colour and reports validity', () => {
  const onValid = vi.fn();
  render(<Harness initial="#e85d3a" onValid={onValid} />);
  fireEvent.change(hex(), { target: { value: '#93zz' } });
  expect(stored()).toBe('#e85d3a');
  expect(hex().getAttribute('aria-invalid')).toBe('true');
  expect(screen.getByText(/Ungültiger Farbwert/)).toBeTruthy();
  expect(onValid).toHaveBeenLastCalledWith(false);
  fireEvent.change(hex(), { target: { value: '#abc' } });
  expect(stored()).toBe('#aabbcc');
  expect(onValid).toHaveBeenLastCalledWith(true);
});

it('shows an existing non-standard colour untouched and valid', () => {
  const onValid = vi.fn();
  render(<Harness initial="#6366F1" onValid={onValid} />);
  expect(hex().value).toBe('#6366F1');
  expect(stored()).toBe('#6366F1');
  expect(onValid).toHaveBeenLastCalledWith(true);
  expect(screen.getByText('Eigene Farbe')).toBeTruthy();
});
