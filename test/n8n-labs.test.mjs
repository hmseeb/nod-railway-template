// Focused pin test for the secondary nod-n8n-labs listing (cb5f9c7e), from the
// sanitized snapshot of its Auromations config. The non-pin digest locks every
// service/volume ID, variable and other field so a bump is secondary-only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(join(root, f), 'utf8');
const tag = read('NOD_VERSION').trim();
const version = tag.replace(/^nod-v/, '');
const baseline = JSON.parse(read('test/fixtures/nod-n8n-labs.sanitized.json'));
const services = Object.values(baseline.services);
const byName = Object.fromEntries(services.map((s) => [s.name, s]));

test('sanitized snapshot is the secondary nod-n8n-labs listing', () => {
  assert.equal(baseline.template.id, 'cb5f9c7e-e6ac-473d-8612-8982b363da3d');
  assert.equal(baseline.template.code, 'nod-n8n-labs');
  assert.deepEqual(services.map((s) => s.name).sort(), ['Browser', 'Nod', 'Postgres', 'Workspace']);
});

test('secondary images and icon use the pinned version', () => {
  for (const [name, image] of [
    ['Nod', `ghcr.io/hmseeb/nod-railway-server:${version}`],
    ['Workspace', `ghcr.io/hmseeb/nod-railway-workspace:${version}`],
    ['Browser', `ghcr.io/hmseeb/nod-railway-browser:${version}`],
  ]) {
    assert.equal(byName[name].source.image, image, name);
  }
  assert.ok(byName.Nod.icon.includes(`/${tag}/`), byName.Nod.icon);
});

test('pin delta preserves every secondary ID, variable and other field', () => {
  const copy = JSON.parse(JSON.stringify(baseline));
  for (const s of Object.values(copy.services)) {
    if (['Nod', 'Workspace', 'Browser'].includes(s.name)) delete s.source.image;
    if (s.name === 'Nod') delete s.icon;
  }
  const digest = createHash('sha256')
    .update(JSON.stringify(copy))
    .digest('hex');
  assert.equal(digest, 'edda6eb88b12851533456f5508f88f873121f6269dadb5425d92e155b4e85759');
});
