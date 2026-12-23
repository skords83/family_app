// @vitest-environment node
import { expect, it } from 'vitest';
import { buildInfo } from './buildInfo.mjs';

it('uses CI build arguments before the local checkout', () => {
  const info = buildInfo({ GITHUB_SHA: '0123456789abcdef', BUILD_DATE: '2026-12-23T10:00:00Z', APP_VERSION: '2.1.0' });
  expect(info).toEqual({
    NEXT_PUBLIC_APP_VERSION: '2.1.0',
    NEXT_PUBLIC_GIT_COMMIT: '0123456',
    NEXT_PUBLIC_BUILD_DATE: '2026-12-23T10:00:00.000Z',
  });
});

it('falls back to the local Git checkout and package version', () => {
  const info = buildInfo({});
  expect(info.NEXT_PUBLIC_APP_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  expect(info.NEXT_PUBLIC_GIT_COMMIT).toMatch(/^[0-9a-f]{7}(-dirty)?$/);
  expect(Number.isFinite(Date.parse(info.NEXT_PUBLIC_BUILD_DATE))).toBe(true);
});

it('rejects garbage commits and honours SOURCE_DATE_EPOCH', () => {
  const info = buildInfo({ GIT_COMMIT: 'not a sha', SOURCE_DATE_EPOCH: '1766484000' });
  expect(info.NEXT_PUBLIC_GIT_COMMIT).toBe('');
  expect(info.NEXT_PUBLIC_BUILD_DATE).toBe('2025-12-23T10:00:00.000Z');
});
