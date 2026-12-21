import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { sealRelease } from './release-artifact.mjs';
import { frontendManifest, restoreAlphaTab, uploadFrontend } from './frontend-release.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(value => value.repeat(40));
const stem = a + '-' + hash('archive');
const prefix = 'third-party/alphatab/' + stem;
const contract = { contract: 'same-page-storage-v15-sync-v1' };
const dirs = [];
afterEach(async () => {
  for (const cwd of dirs.splice(0)) await rm(cwd, { recursive: true, force: true });
});

async function build(id, notices = 'notices') {
  const cwd = await mkdtemp(path.join(tmpdir(), 'alpha-release-'));
  dirs.push(cwd);
  const source = {
    packageName: '@coderline/alphatab', sourceCommit: a, sha256: hash('archive'),
    archive: stem + '.tgz', license: stem + '-LICENSE.txt', notices: stem + '-LICENSE.header.txt',
  };
  const client = {
    'index.html': `<meta name="same-page-build-id" content="${id}">`, 'sw.js': id,
    'build.json': JSON.stringify({ buildId: id, scripts: { '/assets/app.js': hash(id) } }),
    'assets/app.js': id, 'shell-manifest.json': '{}', 'manifest.webmanifest': '{}',
    [prefix + '.tgz']: 'archive', [prefix + '.json']: JSON.stringify(source),
    [prefix + '-LICENSE.txt']: 'license', [prefix + '-LICENSE.header.txt']: notices,
  };
  for (const [file, body] of Object.entries({
    'wrangler.jsonc': '{}', 'package-lock.json': '{}', 'migrations/init.sql': 'SELECT 1;',
    'dist/same_page/index.js': id, 'dist/release-storage.json': JSON.stringify(contract),
    'dist/release-storage-probe.js': 'probe',
    ...Object.fromEntries(Object.entries(client).map(([name, bytes]) => ['dist/client/' + name, bytes])),
  })) {
    await mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
    await writeFile(path.join(cwd, file), body);
  }
  await sealRelease({ cwd, sha: id });
  return { cwd, contract, manifest: await frontendManifest(cwd, id) };
}

function fixture() {
  const objects = new Map(), puts = [], rows = [];
  const bucket = {
    async put(key, bytes, { onlyIf, customMetadata }) {
      expect(onlyIf).toEqual({ etagDoesNotMatch: '*' });
      puts.push(key);
      if (objects.has(key)) return null;
      objects.set(key, { arrayBuffer: async () => Buffer.from(bytes), customMetadata });
      return {};
    },
    async get(key) { return objects.get(key); },
  };
  const pointer = { stable: a, beta: b, revision: 5 };
  const query = async (sql, params) => {
    expect(sql.startsWith('SELECT ')).toBe(true);
    return { results: params ? rows.filter(row => row.build_id > params[0]).slice(0, 1) : [pointer] };
  };
  const publish = async artifact => {
    const digest = await uploadFrontend({ bucket, ...artifact });
    rows.push({ build_id: artifact.manifest.buildId, manifest_digest: digest });
  };
  return { bucket, objects, puts, publish, restore: apply => restoreAlphaTab({ bucket, query, pointer, apply }) };
}

it('reuses only a complete identical quartet and restores copies for every retained seal, including off-channel builds', async () => {
  const { objects, puts, publish, restore } = fixture();
  const legacy = await build(a);
  delete legacy.manifest.alphaTabSources;
  await publish(legacy);
  const original = new Map(objects);
  await publish(await build(b));
  await publish(await build(c));
  const shared = () => puts.filter(key => key.startsWith('alphatab/v1/'));
  expect(shared()).toHaveLength(4);
  await publish(await build(d, 'updated notices'));
  expect(shared()).toHaveLength(8);
  const before = puts.length;
  expect(await restore()).toMatchObject({ sharedBuilds: 3, files: 12, missingCopies: 12 });
  expect(puts).toHaveLength(before);
  await restore(true);
  expect(await restore()).toMatchObject({ missingCopies: 0 });
  await restore(true);
  expect(puts).toHaveLength(before + 12);
  for (const key of puts.slice(before)) expect(key).toMatch(/^releases\/[bcd]{40}\/third-party\/alphatab\//);
  for (const [key, value] of original) expect(objects.get(key)).toBe(value);
  objects.get(`releases/${b}/${prefix}.tgz`).customMetadata.sha256 = 'bad';
  await expect(restore(true)).rejects.toThrow('metadata');
  expect(puts).toHaveLength(before + 12);
});

it('rejects a damaged shared object before sealing or restoring and never replaces it', async () => {
  const { objects, publish, restore } = fixture();
  await publish(await build(a));
  await publish(await build(b));
  const key = [...objects.keys()].find(key => key.endsWith('.tgz'));
  objects.get(key).arrayBuffer = async () => Buffer.from('corrupt');
  await expect(publish(await build(c))).rejects.toThrow('digest');
  expect(objects.has(`releases/${c}/sealed.json`)).toBe(false);
  await expect(restore()).rejects.toThrow('digest');
  objects.delete(key);
  await expect(restore()).rejects.toThrow('Missing alphaTab object');
});

it('checks the winning bytes after a lost create race and fails closed on a missing quartet member', async () => {
  const { bucket, objects, publish } = fixture();
  const put = bucket.put;
  bucket.put = async (key, bytes, options) => {
    if (!key.endsWith('.tgz')) return put(key, bytes, options);
    await put(key, 'corrupt', options);
    return null;
  };
  await expect(publish(await build(a))).rejects.toThrow('digest');
  expect(objects.has(`releases/${a}/sealed.json`)).toBe(false);
  const incomplete = await build(b);
  delete incomplete.manifest.files[prefix + '-LICENSE.txt'];
  await expect(publish(incomplete)).rejects.toThrow('Invalid shared alphaTab source set');
  expect(objects.has(`releases/${b}/claim.json`)).toBe(false);
});
