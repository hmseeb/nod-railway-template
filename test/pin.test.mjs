// Every place that names the Nod release must match NOD_VERSION, so a bump can't ship half-done.
// Run: node --test test/pin.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(join(root, f), 'utf8');
const tag = read('NOD_VERSION').trim();
const version = tag.replace(/^nod-v/, '');
const sheet = JSON.parse(read('template.json'));

test('NOD_VERSION is a nod-v tag', () => assert.match(tag, /^nod-v\d+\.\d+\.\d+$/));

// Latest upstream release at the last bump (gh release list -R n8n-io/nod). Raise it on every bump.
const LATEST = [0, 10, 15];
test('pin is at least the latest audited upstream release', () => {
  const v = version.split('.').map(Number);
  const cmp = v.findIndex((n, i) => n !== LATEST[i]);
  assert.ok(cmp === -1 || v[cmp] > LATEST[cmp], `${version} < ${LATEST.join('.')}`);
});

test('template images use the pinned version', () => {
  for (const name of ['Nod', 'Workspace', 'Browser']) {
    const image = sheet.services[name].source.image;
    assert.equal(image.split(':')[1], version, `${name}: ${image}`);
  }
});

test('icons, notes and docs name the pinned tag', () => {
  assert.ok(sheet.services.Nod.icon.includes(`/${tag}/`), sheet.services.Nod.icon);
  assert.ok(sheet.$note.startsWith(`Build sheet for Nod ${version} (n8n-io/nod, Apache-2.0, tag ${tag},`));
  assert.ok(read('publish.py').includes(`/nod/${tag}/public/nod-logo.png`), 'publish.py ICON');
  assert.ok(read('README.md').includes(`n8n-io/nod) ${version},`), 'README.md');
  assert.ok(read('TEMPLATE_OVERVIEW.md').includes(`pinned release (${version})`), 'TEMPLATE_OVERVIEW.md');
});
