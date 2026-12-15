import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export async function createBrowserBuildWorkspace(root = process.cwd()) {
  const cwd = await mkdtemp(join(tmpdir(), 'same-page-browser-build-'));
  const dispose = () => rm(cwd, { recursive: true, force: true });
  try {
    const configuration = (await readdir(root)).filter(name =>
      /^(?:package(?:-lock)?\.json|tsconfig(?:\.[\w-]+)?\.json|(?:vite|vitest[\w.-]*|eslint)\.config\.[jt]s|wrangler\.jsonc|index\.html)$/.test(name));
    await Promise.all([...configuration, 'src', 'worker', 'service-worker', 'scripts', 'public', 'design', 'migrations', 'packages'].map(name =>
      cp(join(root, name), join(cwd, name), { recursive: true })));
    const modules = join(cwd, 'node_modules');
    await mkdir(join(modules, '@same-page'), { recursive: true });
    await symlink(join(cwd, 'packages/player'), join(modules, '@same-page/player'), 'dir');
    await Promise.all((await readdir(join(root, 'node_modules'), { withFileTypes: true }))
      .filter(entry => !['@same-page', '.tmp', '.vite', '.vite-temp'].includes(entry.name))
      .map(entry => symlink(join(root, 'node_modules', entry.name), join(modules, entry.name), entry.isDirectory() ? 'dir' : 'file')));
  } catch (error) {
    await dispose();
    throw error;
  }

  let prepared = false;
  return {
    cwd,
    dispose,
    async build(buildId, { channels, connections, saveAs } = {}) {
      const env = { ...process.env, SAME_PAGE_BUILD_ID: buildId, SAME_PAGE_RELEASE_CHANNELS: channels ? '1' : '0' };
      if (connections !== undefined) env.VITE_CONNECTIONS_ENABLED = String(connections);
      try {
        // The required checks job already runs the no-emit project typecheck.
        // Build the player and its source archive once per isolated workspace.
        const options = { cwd, env, signal: AbortSignal.timeout(180_000), maxBuffer: 4 * 1024 * 1024 };
        if (!prepared) {
          await run('npm', ['run', 'build:player'], options);
          await run('npm', ['run', 'copy:native-source'], options);
        }
        await run('npm', ['run', 'build:artifacts'], options);
      } catch (error) {
        throw new Error('Browser fixture build failed\n' + (error.stderr || error.stdout || error.message), { cause: error });
      }
      prepared = true;
      const dist = join(cwd, 'dist');
      const identity = JSON.parse(await readFile(join(dist, 'client/build.json'), 'utf8'));
      assert.equal(identity.buildId, buildId);
      assert.equal(identity.assetBase, channels ? `/_releases/${buildId}/` : '/');
      if (!saveAs) return dist;
      const saved = join(cwd, saveAs);
      await rename(dist, saved);
      return saved;
    },
  };
}

export async function readBrowserBuildPair(paths, channels) {
  assert.equal(paths.length, 2, 'Expected two build directories');
  const releases = await Promise.all(paths.map(async path => {
    const dist = resolve(path);
    const client = join(dist, 'client');
    const { buildId, assetBase } = JSON.parse(await readFile(join(client, 'build.json'), 'utf8'));
    assert.match(buildId, /^[a-f0-9]{40}$/);
    assert.equal(assetBase, channels ? `/_releases/${buildId}/` : '/');
    return { dist, client, buildId };
  }));
  assert.notEqual(releases[0].buildId, releases[1].buildId, 'Expected different build identities');
  return releases;
}

export async function buildBrowserPair(workspace, channels) {
  const mode = channels ? 'channel' : 'root';
  return [
    await workspace.build('a'.repeat(40), { channels, connections: false, saveAs: mode + '-a' }),
    await workspace.build('b'.repeat(40), { channels, connections: false, saveAs: channels ? undefined : mode + '-b' }),
  ];
}
