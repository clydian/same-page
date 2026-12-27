import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { root, patch, version } from './patch-alphatab.mjs';

const { values: { output } } = parseArgs({ options: { output: { type: 'string' } } });
const upstreamCommit = '9f1aa10460df1b326123d28a2222f7b20d081e61';
const upstreamUrl = 'https://github.com/CoderLine/alphaTab/tree/' + upstreamCommit;
const files = Object.fromEntries(['LICENSE', 'LICENSE.header', 'dist/alphaTab.core.mjs', 'dist/alphaTab.d.ts']
  .map(name => [name, readFileSync(join(root, name))]));
// npm packs with stable timestamps and permissions across checkouts.
const stage = mkdtempSync(join(tmpdir(), 'alphatab-source-'));
let archive;
try {
  mkdirSync(join(stage, 'dist'));
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(stage, name), bytes);
  writeFileSync(join(stage, 'package.json'), JSON.stringify({ name: 'alphatab-source', version, license: 'MPL-2.0' }));
  writeFileSync(join(stage, 'alphatab.patch'), patch);
  writeFileSync(join(stage, 'README.md'), `Same Page modifications to @coderline/alphatab@${version} (MPL-2.0).
${upstreamUrl}
Apply alphatab.patch with -p1 to the npm package (LF). Patched files included.
`);
  execFileSync('npm', ['pack', '--offline', '--ignore-scripts', '--silent'], { cwd: stage });
  archive = readFileSync(join(stage, `alphatab-source-${version}.tgz`));
} finally {
  rmSync(stage, { recursive: true, force: true });
}
const sha256 = createHash('sha256').update(archive).digest('hex');
const stem = `${upstreamCommit}-${sha256}`;
const manifest = { schemaVersion: 1, packageName: '@coderline/alphatab', packageVersion: version,
  upstreamUrl, upstreamCommit, sourceCommit: upstreamCommit, sha256, archive: stem + '.tgz',
  license: stem + '-LICENSE.txt', notices: stem + '-LICENSE.header.txt' };
mkdirSync(output, { recursive: true });
for (const [name, data] of Object.entries({
  [manifest.archive]: archive, [manifest.license]: files.LICENSE, [manifest.notices]: files['LICENSE.header'],
  [stem + '.json']: Buffer.from(JSON.stringify(manifest, null, 2) + '\n'),
})) {
  const path = join(output, name);
  try { writeFileSync(path, data, { flag: 'wx' }); }
  catch (error) {
    if (error.code !== 'EEXIST' || !readFileSync(path).equals(data)) throw error;
  }
}
