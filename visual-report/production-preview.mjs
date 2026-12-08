import { execFile } from 'node:child_process';
import { cp } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { createBrowserBuildWorkspace } from '../scripts/browser-build-workspace.mjs';
import { startViteServer } from '../scripts/vite-server.mjs';

// Production visual suites run concurrently. Own both the build and preview so
// a second suite cannot replace the hashes, asset base or worker underneath us.
export async function startProductionPreview() {
 const root = process.cwd(), workspace = await createBrowserBuildWorkspace();
 const run = promisify(execFile);
 try {
  // Checkout and the test container can have different owners. Trust only this
  // invocation's workspace, without changing global Git configuration.
  const { stdout } = await run('git', ['-c', `safe.directory=${root}`, 'rev-parse', 'HEAD'], { cwd: root });
  const buildId = stdout.trim();
  await workspace.build(buildId, { channels: true });
  const env = { ...process.env, SAME_PAGE_BUILD_ID: buildId, SAME_PAGE_RELEASE_CHANNELS: '1' };
  const server = await startViteServer({ script: 'preview', cwd: workspace.cwd, env });
  return { ...server, buildId, stop: async () => { try { await server.stop(); } finally { await workspace.dispose(); } } };
 } catch (error) {
  // startViteServer writes UUID-named process/port diagnostics under its cwd.
  // Preserve them in the caller's upload directory before deleting the build.
  await cp(path.join(workspace.cwd, 'artifacts/verification/server-startup'), path.join(root, 'artifacts/verification/server-startup'), { recursive: true }).catch(() => undefined);
  await workspace.dispose();
  throw error;
 }
}
