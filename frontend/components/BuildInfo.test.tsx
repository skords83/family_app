import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { BuildInfo } from './BuildInfo';

afterEach(cleanup);

it('renders Berlin build time and marks unknown values', () => {
  render(<BuildInfo version="1.0.0" commit="3dfeb4c" date="2026-12-23T10:00:00Z" />);
  expect(screen.getByLabelText('Versionsinformationen').textContent).toBe(
    'Version 1.0.0 · Commit 3dfeb4c · Build 23.12.2026, 11:00',
  );
  cleanup();
  render(<BuildInfo version="" commit="" date="" />);
  expect(screen.getByLabelText('Versionsinformationen').textContent).toBe(
    'Version unbekannt · Commit unbekannt · Build unbekannt',
  );
});
