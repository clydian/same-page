import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { openFixtureStorage } from './fixture-storage.mjs';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

// Browser regressions consume the original sealed production bytes via ASSETS.
// Seed only the isolated bridge catalog needed by their real release-permission
// checks. Publishing/R2 asset integrity has its own full release integration suite.
export async function preparePreviewRelease({ cwd, statePath, configPath, bindings }) {
  const identity = JSON.parse(await readFile(path.join(cwd, 'dist/client/build.json'), 'utf8'));
  if (identity.assetBase === '/') return;
  const id = identity.buildId;
  if (!/^[a-f0-9]{40}$/.test(id) || identity.assetBase !== `/_releases/${id}/`) throw new Error('invalid_preview_release');
  const index = await readFile(path.join(cwd, 'dist/client/index.html'));
  const seal = JSON.stringify({ buildId: id, contract: 'same-page-storage-v15-sync-v1',
    storageDigest: hash(await readFile(path.join(cwd, 'dist/release-storage.json'))),
    probeDigest: hash(await readFile(path.join(cwd, 'dist/release-storage-probe.js'))),
    files: { 'index.html': { sha256: hash(index), bytes: index.length, contentType: 'text/html' } } });
  async function seed({ DB, FRONTEND_RELEASES }) {
    await DB.batch([
      DB.prepare('INSERT OR IGNORE INTO frontend_releases VALUES(?,?,?,?,1)').bind(id, hash(seal), 'same-page-storage-v15-sync-v1', 1),
      DB.prepare('INSERT OR IGNORE INTO release_channels VALUES(1,?,?,1)').bind(id, id),
    ]);
    await FRONTEND_RELEASES.put(`releases/${id}/sealed.json`, seal);
  }

  // Storage smoke has already migrated this fixture's private DB. Seed before
  // disposal instead of starting two Wrangler CLI processes for every preview.
  if (bindings) return seed(bindings);

  // Standalone previews (visual and loading) have no prior storage setup.
  const { unstable_splitSqlQuery } = await import('wrangler');
  const schema = (await readFile(path.join(cwd, 'migrations/0034_release_channels.sql'), 'utf8'))
    .split('CREATE TABLE release_compatibility')[0];
  const platform = await openFixtureStorage(statePath, configPath);
  try {
    const { DB } = platform.env;
    await DB.batch(unstable_splitSqlQuery(schema).map(query => DB.prepare(query)));
    await seed(platform.env);
  } finally { await platform.dispose(); }
}
