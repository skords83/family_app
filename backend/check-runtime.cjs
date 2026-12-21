'use strict';
const fs = require('node:fs'),
  assert = require('node:assert/strict');
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const root = fs.existsSync('/source/lock.json') ? '/source' : null;
const path = require('node:path');
const app = root ? '/app' : path.join(__dirname, 'runtime');
for (const name of ['shared', 'backend']) {
  const src = read(root ? root + '/' + name + '.json' : path.join(__dirname, '..', name, 'package.json'));
  const actual = read(app + '/' + name + '/package.json');
  for (const k of ['name', 'version', 'dependencies', 'main', 'types']) assert.deepEqual(actual[k], src[k]);
  assert(!actual.devDependencies && !actual.scripts);
}
const src = read(root ? '/source/root.json' : path.join(__dirname, '../package.json'));
assert.deepEqual(read(app + '/package.json').overrides, src.overrides);
const source = read(root ? '/source/lock.json' : path.join(__dirname, '../package-lock.json')).packages;
const pins = new Set(
  Object.entries(source)
    .filter(([k, v]) => v.integrity)
    .map(([k, v]) => [k.split('node_modules/').pop(), v.version, v.integrity].join('|')),
);
for (const [k, v] of Object.entries(read(app + '/package-lock.json').packages)) {
  if (!k.includes('node_modules/') || v.link) continue;
  const name = k.split('node_modules/').pop();
  assert(!v.dev && v.integrity && v.resolved.startsWith('https://registry.npmjs.org/'));
  assert(pins.has([name, v.version, v.integrity].join('|')), name + ' drift');
  assert(!['glob', 'brace-expansion', 'tar', 'npm', 'undici', 'typescript', 'ts-node-dev'].includes(name));
}
