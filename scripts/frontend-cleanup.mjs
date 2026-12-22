import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { verifyCompatibilityReport } from './frontend-release.mjs';
import { snapshotProtected, unconfirmed609 } from './frontend-cleanup-609.mjs';
import { sharedAlphaTabKey, releaseManifestSchema, releaseContract as contract } from '../src/shared/release-channels.ts';

export const BUCKET = 'same-page-frontend-releases';
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const sha = /^[a-f0-9]{40}$/;
const hash = /^[a-f0-9]{64}$/;
const releaseKey = /^releases\/([a-f0-9]{40})\/([a-zA-Z0-9_.@-]+(?:\/[a-zA-Z0-9_.@-]+)*)$/;
const snapshotKeep = new Set(snapshotProtected);
export const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const requiredFiles = ['index.html', 'sw.js', 'build.json', 'shell-manifest.json', 'manifest.webmanifest'];

function reconcileChannels({ channels, promotions, audit }, now) {
  assert.match(channels.stable ?? '', sha, 'Missing Stable target');
  assert.match(channels.beta ?? '', sha, 'Missing Beta target');
  assert.ok(Number.isSafeInteger(channels.revision) && channels.revision >= 1, 'Invalid channel revision');
  const { root, attempts } = audit;
  const validTime = time => Number.isSafeInteger(time) && time > 0 && time <= now;
  assert.match(root?.build ?? '', sha, 'Missing verified channel initialization');
  assert.ok(validTime(root.admittedAt), 'Invalid channel initialization time');
  let stable = root.build, beta = root.build, revision = 1, nextPromotion = 0;
  let earliestBeta = root.admittedAt;
  const history = new Set([stable]);
  const held = new Map(), retired = new Map();
  const switches = [];

  // Promotions use the revision observed at the write. A promotion can race
  // the completion of an Actions step after its Beta CAS has succeeded.
  function promoteBefore(nextBetaStarts) {
    for (const promotion of promotions.slice(nextPromotion)) {
      const { previous_stable, expected_beta, expected_revision, created_at } = promotion;
      assert.ok(Number.isSafeInteger(expected_revision) && expected_revision >= revision, 'Invalid Stable promotion revision');
      if (expected_revision > revision) break;
      assert.equal(previous_stable, stable, 'Stable promotion chain is incomplete');
      assert.equal(expected_beta, beta, 'Stable promotion does not match the verified Beta');
      assert.ok(validTime(created_at) && created_at >= earliestBeta && created_at <= nextBetaStarts, 'Invalid Stable promotion time');
      assert.notEqual(stable, beta, 'Unexpected promotion of the current Stable');
      stable = beta;
      history.add(stable);
      nextPromotion++;
      revision++;
    }
  }

  let lastAdmission = root.admittedAt;
  for (const entry of attempts) {
    assert.match(entry.build ?? '', sha);
    if (entry.state === 'uncertain' || entry.state === 'in-flight') {
      if (held.get(entry.build) !== 'in-flight') held.set(entry.build, entry.state);
      continue;
    }
    if (entry.state === 'skipped') continue;
    assert.equal(entry.state, 'admitted', 'Unknown admission evidence');
    assert.ok(validTime(entry.startedAt) && validTime(entry.admittedAt)
      && entry.startedAt >= lastAdmission && entry.admittedAt >= entry.startedAt, 'Beta admissions are out of order');
    lastAdmission = entry.admittedAt;
    if (entry.build === beta) continue;
    promoteBefore(entry.admittedAt);
    retired.set(beta, entry);
    retired.delete(entry.build);
    beta = entry.build;
    earliestBeta = entry.startedAt;
    switches.push(entry);
    revision++;
  }
  promoteBefore(now);
  // The successful steps give a minimum count of pointer changes. An
  // ambiguous attempt could have switched to the next confirmed SHA earlier,
  // but any additional switch would leave an unexplained D1 revision.
  assert.equal(nextPromotion, promotions.length, 'Stable promotion history is incomplete');
  assert.deepEqual({ stable, beta, revision }, channels, 'Channel state does not match the admission and promotion audit');
  const previous = switches.at(-2)?.build ?? root.build;
  return { history, held, retired, current: new Set([stable, beta, previous]) };
}

export async function inventory(store) {
  const objects = [], cursors = new Set(), keys = new Set();
  let cursor;
  do {
    const page = await store.list(cursor);
    assert.ok(Array.isArray(page.objects), 'Invalid R2 listing');
    for (const object of page.objects) {
      assert.ok(typeof object.key === 'string' && object.key.length > 0 && !keys.has(object.key), 'Duplicate/invalid R2 key');
      assert.ok(Number.isSafeInteger(object.bytes) && object.bytes >= 0 && typeof object.etag === 'string' && object.etag, 'Missing R2 object identity');
      keys.add(object.key);
      assert.ok(Number.isSafeInteger(object.lastModified) && object.lastModified > 0, 'Missing R2 last modified timestamp');
      objects.push({ key: object.key, bytes: object.bytes, etag: object.etag, lastModified: object.lastModified });
    }
    cursor = page.cursor;
    if (cursor !== undefined) {
      assert.ok(typeof cursor === 'string' && cursor.length > 0 && !cursors.has(cursor), 'R2 pagination did not advance');
      cursors.add(cursor);
    }
  } while (cursor !== undefined);
  return objects.sort((a, b) => a.key.localeCompare(b.key, 'en'));
}

async function checkedBytes(store, key, expected, bytes) {
  const object = await store.get(key);
  assert.ok(object, `Missing protected object: ${key}`);
  const body = object.body;
  assert.equal(digest(body), expected, `Protected object hash mismatch: ${key}`);
  if (bytes !== undefined) {
    assert.equal(body.length, bytes, `Protected object size mismatch: ${key}`);
    assert.equal(object.sha256, expected, `Protected serving metadata mismatch: ${key}`);
  }
  return body;
}

// Four readers bound memory and avoid serially downloading two complete releases.
async function verifyFiles(files, check) {
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < files.length) await check(files[next++]);
  }));
}

export async function verifyProtected(store, catalog, verify) {
  const manifests = new Map();
  for (const id of verify) {
    const row = catalog.releases.find(row => row.build_id === id);
    assert.ok(row?.ready === 1 && row.contract === contract, 'Protected release is not ready');
    assert.match(row.manifest_digest ?? '', hash);
    const prefix = `releases/${id}/`;
    const sealed = await checkedBytes(store, prefix + 'sealed.json', row.manifest_digest);
    assert.ok(sealed.length <= 512 * 1024, 'Oversized manifest');
    const manifest = releaseManifestSchema.parse(JSON.parse(sealed));
    assert.equal(manifest.buildId, id);
    for (const file of requiredFiles) assert.ok(Object.hasOwn(manifest.files, file), `Missing sealed ${file}`);
    const files = Object.entries(manifest.files);
    for (const [file] of files) {
      assert.match(file, /^(?!.*(?:^|\/)\.\.?($|\/))[a-zA-Z0-9_./@-]+$/);
      assert.ok(!file.startsWith('/') && !['sealed.json', 'claim.json', 'storage.json', 'storage-probe.js'].includes(file), 'Unsafe manifest path');
    }
    await checkedBytes(store, prefix + 'claim.json', row.manifest_digest);
    await checkedBytes(store, prefix + 'storage.json', manifest.storageDigest);
    await checkedBytes(store, prefix + 'storage-probe.js', manifest.probeDigest);
    await verifyFiles(files, async ([file, entry]) => {
      const key = await sharedAlphaTabKey(manifest, file) ?? prefix + file;
      await checkedBytes(store, key, entry.sha256, entry.bytes);
    });
    manifests.set(id, manifest);
  }
  const { stable, beta } = catalog.channels;
  if (stable !== beta) {
    assert.ok(catalog.proof, 'Current channel compatibility proof missing');
    const bytes = await checkedBytes(store, `compatibility/${beta}/${stable}.json`, catalog.proof.report_digest);
    assert.ok(bytes.length <= 4096, 'Oversized compatibility report');
    verifyCompatibilityReport(JSON.parse(bytes), {
      stable, candidate: beta, stableProbe: manifests.get(stable).probeDigest, candidateProbe: manifests.get(beta).probeDigest,
    });
  }
}

function releaseBuild(key) {
  const match = releaseKey.exec(key);
  return match && !match[2].split('/').some(part => part === '.' || part === '..') ? match[1] : null;
}

function retention(catalog, objects, now) {
  const { current, history, held, retired } = reconcileChannels(catalog, now);
  const historic = [...history].sort();
  const latestWrites = new Map();
  const unsafe = new Set();
  for (const object of objects) {
    const build = /^releases\/([a-f0-9]{40})\//.exec(object.key)?.[1];
    if (!build) continue;
    latestWrites.set(build, Math.max(latestWrites.get(build) ?? 0, object.lastModified));
    if (!releaseBuild(object.key)) unsafe.add(build);
  }
  const missingHistory = historic.filter(id => !current.has(id) && !latestWrites.has(id));
  assert.ok(missingHistory.length <= 3 && missingHistory.every(id => snapshotKeep.has(id)), 'Unexpected missing historical Stable release');
  const verify = [...new Set([...current, ...historic.filter(id => latestWrites.has(id))])].sort();
  const protectedBuilds = new Set([...current, ...history, ...snapshotProtected, unconfirmed609, ...held.keys()]);
  const registrations = new Map(catalog.releases.map(row => [row.build_id, row]));
  assert.equal(registrations.size, catalog.releases.length, 'Repeated release registration');
  const decisions = [...latestWrites.keys()].sort().map(build => {
    const row = registrations.get(build);
    const exit = retired.get(build);
    let reason = 'verified-superseded';
    if (held.has(build)) reason = held.get(build);
    else if (protectedBuilds.has(build)) reason = 'protected';
    else if (!exit) reason = 'retirement-unverified';
    else if (now - exit.admittedAt < RETENTION_MS) reason = 'within-seven-days';
    else if (row?.ready !== 1 || row.contract !== contract || !hash.test(row.manifest_digest)) reason = 'release-unverified';
    else if (latestWrites.get(build) >= exit.admittedAt) reason = 'write-after-retirement';
    else if (unsafe.has(build)) reason = 'unknown-version-keys';
    if (reason !== 'verified-superseded') protectedBuilds.add(build);
    return { build, reason, ...(exit && { retiredAt: exit.admittedAt, supersededBy: exit.build }) };
  });
  return { keep: [...protectedBuilds].sort(), verify, missingHistory, decisions };
}

function classify(objects, decisions) {
  const eligible = new Set(decisions.filter(entry => entry.reason === 'verified-superseded').map(entry => entry.build));
  return objects.map(object => {
    const build = releaseBuild(object.key);
    return { ...object, disposition: !build ? 'review' : eligible.has(build) ? 'delete' : 'keep' };
  });
}

export async function previewCleanup(store, source, now = Date.now()) {
  assert.match(source ?? '', sha, 'Trusted control SHA required');
  const catalog = await store.catalog();
  const objects = await inventory(store);
  const protectedReleases = retention(catalog, objects, now);
  await verifyProtected(store, catalog, protectedReleases.verify);
  assert.deepEqual(await inventory(store), objects, 'Inventory changed during preview; generate a new preview');
  assert.deepEqual(await store.catalog(), catalog, 'Channels/catalog changed during preview; generate a new preview');
  return {
    version: 3, bucket: BUCKET, source, createdAt: new Date(now).toISOString(), catalog, ...protectedReleases,
    objects: classify(objects, protectedReleases.decisions),
  };
}

function validatePlan(plan, source) {
  assert.equal(plan.version, 3, 'A current frontend cleanup preview is required; generate a new preview');
  assert.equal(plan.bucket, BUCKET);
  assert.equal(plan.source, source, 'Controls changed; generate a new preview');
  const now = Date.parse(plan.createdAt);
  assert.ok(Number.isSafeInteger(now) && now > 0 && now <= Date.now(), 'Invalid preview timestamp');
  const objects = plan.objects.map(({ key, bytes, etag, lastModified }) => ({ key, bytes, etag, lastModified }));
  const keys = new Set(objects.map(object => object.key));
  assert.equal(keys.size, objects.length, 'Duplicate plan object');
  const { keep, verify, missingHistory, decisions } = retention(plan.catalog, objects, now);
  assert.deepEqual({ keep: plan.keep, verify: plan.verify, missingHistory: plan.missingHistory, decisions: plan.decisions },
    { keep, verify, missingHistory, decisions }, 'Plan protection changed; generate a new preview');
  assert.deepEqual(plan.objects, classify(objects, decisions), 'Plan classification changed; generate a new preview');
}

function assertUnchangedInventory(current, plan, deleted) {
  const expected = new Map(plan.objects.filter(object => !deleted.has(object.key)).map(object => [object.key, object]));
  for (const object of current) {
    const previous = expected.get(object.key);
    assert.ok(previous && previous.bytes === object.bytes && previous.etag === object.etag
      && previous.lastModified === object.lastModified, `Inventory changed: ${object.key}; generate a new preview`);
    expected.delete(object.key);
  }
  assert.ok(!expected.size, `Object missing: ${expected.keys().next().value}; generate a new preview`);
}

export async function applyCleanup(store, plan, { source, journal = async () => {} }) {
  validatePlan(plan, source);
  const deleted = new Set(), results = { deleted: [], pendingBatch: null, complete: false };
  const check = async () => {
    assertUnchangedInventory(await inventory(store), plan, deleted);
    assert.deepEqual(await store.catalog(), plan.catalog, 'Channels/catalog changed; generate a new preview');
  };
  await journal(results);
  await check();
  await verifyProtected(store, plan.catalog, plan.verify);
  const pending = plan.objects.filter(object => object.disposition === 'delete');
  for (let offset = 0; offset < pending.length; offset += 500) {
    await check();
    const keys = pending.slice(offset, offset + 500).map(object => object.key);
    results.pendingBatch = keys;
    await journal(results);
    const result = await store.deleteBatch(keys);
    results.lastBatch = result;
    results.pendingBatch = null;
    const acknowledged = new Set(result.deleted ?? []);
    assert.ok([...acknowledged].every(key => keys.includes(key)), 'Unexpected deletion acknowledgement');
    for (const key of acknowledged) deleted.add(key);
    results.deleted.push(...acknowledged);
    await journal(results);
    assert.ok(!result.errors?.length && keys.every(key => acknowledged.has(key)), 'Partial R2 deletion; inspect journal and generate a new preview');
  }
  await check();
  await verifyProtected(store, plan.catalog, plan.verify);
  await check();
  results.complete = true;
  await journal(results);
  return results;
}

export function cleanupReport(plan) {
  const summarize = disposition => {
    const objects = plan.objects.filter(object => object.disposition === disposition);
    return `${objects.length} objects / ${objects.reduce((sum, object) => sum + object.bytes, 0)} bytes`;
  };
  const versions = new Map();
  for (const object of plan.objects.filter(object => object.disposition === 'delete')) {
    const build = releaseBuild(object.key);
    if (!versions.has(build)) versions.set(build, { count: 0, bytes: 0 });
    const total = versions.get(build);
    total.count++;
    total.bytes += object.bytes;
  }
  const skipped = plan.decisions.filter(entry => entry.reason !== 'verified-superseded');
  const { stable, beta, revision } = plan.catalog.channels;
  return [
    '# 前端发布清理预览', '',
    `- 桶 ${plan.bucket}`, `- Stable ${stable}`, `- Beta ${beta}`, `- revision ${revision}`,
    `- 预览时间 ${plan.createdAt}（UTC）`,
    ...plan.catalog.audit.attempts.filter(entry => entry.state === 'admitted').slice(-2).reverse()
      .map(entry => `- 最近已证实准入 ${entry.build} · Actions ${entry.run} / attempt ${entry.attempt}`),
    `- 待删除 ${summarize('delete')}（${versions.size} 个版本目录）`,
    `- 保留版本对象 ${summarize('keep')}`, `- 保留其他对象 ${summarize('review')}`,
    '', '## 已验证保留版本', '', ...plan.verify.map(build => `- ${build}`),
    '', '## 本轮开始时已无 R2 对象的历史 Stable', '', ...(plan.missingHistory.length ? plan.missingHistory.map(build => `- ${build}`) : ['无']),
    '', '## 待删除版本', '', ...(versions.size ? [...versions].map(([build, total]) => {
      const { retiredAt } = plan.decisions.find(entry => entry.build === build);
      return `- ${build} · ${total.count} objects / ${total.bytes} bytes · 退出 Beta ${new Date(retiredAt).toISOString()}`;
    }) : ['无']),
    '', '## 保留的版本目录', '', ...(skipped.length ? skipped.map(({ build, reason }) => `- ${build} · ${reason}`) : ['无']),
    '', '以 plan.json 中 disposition=delete 的对象键、大小、ETag 和时间戳为准。', '',
  ].join('\n');
}
