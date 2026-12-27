import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('patched sources retain the shared archive contract across builds', t => {
  const output = mkdtempSync(join(tmpdir(), 'native-source-test-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('../scripts/copy-native-source.mjs', import.meta.url));
  const copy = () => execFileSync(process.execPath, [script, '--output', output], { stdio: 'pipe' });
  copy();
  copy();
  assert.equal(readdirSync(output).length, 4);
  const name = readdirSync(output).find(file => file.endsWith('.json'));
  const manifest = JSON.parse(readFileSync(join(output, name)));
  const archive = join(output, manifest.archive);
  const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
  assert.equal(name, `${manifest.sourceCommit}-${digest}.json`);
  assert.equal(manifest.sha256, digest);
  assert.equal(manifest.archive, name.replace('.json', '.tgz'));
  writeFileSync(archive, 'damaged');
  assert.throws(copy, /EEXIST/);
});
