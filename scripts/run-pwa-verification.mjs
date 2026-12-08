import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { buildBrowserPair, createBrowserBuildWorkspace } from './browser-build-workspace.mjs';

const flags = process.argv.slice(2);
assert.ok(flags.length === 0 || (flags.length === 1 && flags[0] === '--public-intro'),
  'Usage: npm run test:pwa-update -- [--public-intro]');

async function verify(script, ...args) {
  const child = spawn(process.execPath, [`scripts/${script}.mjs`, ...args], { stdio: 'inherit' });
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${script} exited with ${code ?? signal}`));
    });
  });
}

const workspace = await createBrowserBuildWorkspace();
try {
  const rootBuilds = await buildBrowserPair(workspace, false);
  const channelBuilds = await buildBrowserPair(workspace, true);
  console.log('Prepared two root-path and two channel-enabled fixture builds');
  if (flags.includes('--public-intro')) await verify('verify-public-intro', channelBuilds[0], workspace.cwd);
  await verify('verify-pwa-update', ...rootBuilds);
  await verify('verify-playback-upgrade', ...channelBuilds);
  const current = join(rootBuilds[1], 'client');
  await verify('verify-shell-lifecycle', current);
  await verify('verify-shell-retention');
  await verify('verify-update-diagnostics', current);
  await verify('verify-release-channels');
} finally {
  await workspace.dispose();
}
