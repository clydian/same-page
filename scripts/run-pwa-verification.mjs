import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { buildBrowserPair, createBrowserBuildWorkspace } from './browser-build-workspace.mjs';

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
  const current = join(rootBuilds[1], 'client');

  // Root builds have already been moved out of dist. Only the channel task
  // writes there now. Each verifier owns its server, profile and evidence.
  const verifyRoot = async () => {
    await verify('verify-pwa-update', ...rootBuilds);
    await verify('verify-shell-lifecycle', current);
  };
  const verifyChannels = async () => {
    const channelBuilds = await buildBrowserPair(workspace, true);
    await verify('verify-playback-upgrade', ...channelBuilds);
    await verify('verify-shell-retention');
    await verify('verify-update-diagnostics', current);
    await verify('verify-release-channels');
  };

  // Even on failure, wait for both tasks before removing their inputs.
  const results = await Promise.allSettled([verifyRoot(), verifyChannels()]);
  const errors = results.filter(result => result.status === 'rejected').map(result => result.reason);
  if (errors.length) throw new AggregateError(errors, 'PWA verification failed');
} finally {
  await workspace.dispose();
}
