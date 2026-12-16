import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createBrowserBuildWorkspace } from '../scripts/browser-build-workspace.mjs';
import { startViteServer } from '../scripts/vite-server.mjs';

// Smoke runs after artifact verification. Share only the read-only dist,
// keeping Vite, Worker state and mocked API sessions private to each file.
export async function startProductionPreview({ requireChannels = false } = {}) {
  const { buildId, assetBase } = JSON.parse(await readFile('dist/client/build.json', 'utf8'));
  if (!requireChannels || assetBase === `/_releases/${buildId}/`) {
    return { ...await startViteServer({ script: 'preview' }), buildId };
  }
  // A default local npm run build has unversioned assets. Only the module
  // recovery test needs a second build in this case. Never replace a CI build.
  assert.ok(!process.env.GITHUB_ACTIONS, 'Expected the sealed channel artifact');
  const workspace = await createBrowserBuildWorkspace();
  try {
    await workspace.build(buildId, { channels: true });
    const server = await startViteServer({ script: 'preview', cwd: workspace.cwd });
    return { ...server, buildId, stop: async () => { try { await server.stop(); } finally { await workspace.dispose(); } } };
  } catch (error) {
    await workspace.dispose();
    throw error;
  }
}
