// Version data for the parent area, determined once per build.
// Order: explicit build arguments (Docker/CI), then the local Git checkout.
// Nothing is hard-coded; unknown values stay empty and are shown as unknown.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

function git(...args) {
  try {
    return execFileSync('git', args, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '';
  }
}

/** @param {Record<string, string | undefined>} env */
export function buildInfo(env = process.env) {
  const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
  let commit = (env.GIT_COMMIT || env.GITHUB_SHA || '').trim();
  let dirty = false;
  if (!commit) {
    commit = git('rev-parse', 'HEAD');
    // Tracked local changes are part of the build but not of the commit.
    dirty = !!commit && git('status', '--porcelain', '--untracked-files=no') !== '';
  }
  const epoch = Number(env.SOURCE_DATE_EPOCH);
  const date = env.BUILD_DATE || (Number.isFinite(epoch) && epoch > 0 ? new Date(epoch * 1000) : new Date()).toISOString();
  return {
    NEXT_PUBLIC_APP_VERSION: (env.APP_VERSION || pkg.version || '').trim(),
    NEXT_PUBLIC_GIT_COMMIT: /^[0-9a-f]{7,40}$/i.test(commit) ? commit.slice(0, 7) + (dirty ? '-dirty' : '') : '',
    NEXT_PUBLIC_BUILD_DATE: Number.isFinite(Date.parse(date)) ? new Date(date).toISOString() : '',
  };
}
