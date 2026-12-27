import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { applyPatch, parsePatch } from 'diff';

const require = createRequire(import.meta.url);
export const root = dirname(dirname(require.resolve('@coderline/alphatab')));
export const version = '1.9.0';
export const patch = readFileSync(new URL('../alphatab.patch', import.meta.url), 'utf8');
if (require(join(root, 'package.json')).version !== version ||
    require('../../../package.json').dependencies['@coderline/alphatab-vite'] !== version ||
    require('../package.json').peerDependencies['@coderline/alphatab'] !== version) {
  throw new Error('Review the alphaTab compatibility patch before changing the runtime.');
}

const patched = {
  'b/dist/alphaTab.core.mjs': 'ae014531f2327f4d09e9dd37916a4c4471bc824584042ea8fcd2dfd5f032dcc5',
  'b/dist/alphaTab.d.ts': 'f59bc1121625fef670e7c8f4ca59e7d3bb7a8830f60a06bf0c13b7b7fa9f25d2',
};
const digest = data => createHash('sha256').update(data).digest('hex');

// npm prepare, explicit builds and isolated browser builds can share one installation.
for (const change of parsePatch(patch)) {
  const file = join(root, change.newFileName.slice(2));
  const source = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  const expected = patched[change.newFileName];
  if (digest(source) === expected) continue;
  const result = applyPatch(source, change);
  if (result === false || digest(result) !== expected) throw new Error(`Unexpected alphaTab source in ${file}. Run npm ci.`);
  writeFileSync(file, result);
}
