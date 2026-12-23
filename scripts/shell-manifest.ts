import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const integrity = (bytes: Buffer) => `sha256-${createHash('sha256').update(bytes).digest('base64')}`;

export async function shellManifest(entries: Array<{ url: string; revision?: string | null; size?: number }>, root = path.resolve('dist/client'), buildId?: string, assetBase = "/", origins: string[] = []) {
  if (assetBase !== "/") {
    const file = path.join(root, "index.html");
    let html = await readFile(file, "utf8");
    if (origins.length) {
      const bootstrap = await readFile(new URL('./asset-bootstrap.js', import.meta.url), 'utf8');
      const hosts = origins.map(origin => new URL(origin).origin).join(' ');
      const tags: string[] = [];
      html = html.replace(/<script type="module"[^>]*><\/script>|<link\s+rel="(?:modulepreload|stylesheet|icon|apple-touch-icon|manifest)"[^>]*>/g, tag => {
        tags.push(tag);
        return '';
      });
      if (!tags.some(tag => tag.startsWith('<script'))) throw new Error('missing_release_module');
      html = html.replace('</body>', () => `<template data-origins="${hosts}">${tags.join('\n')}</template><script>${bootstrap}</script></body>`);
    }
    await writeFile(file, html.replace('href="/manifest.webmanifest"', `href="${assetBase}manifest.webmanifest"`));
  }
  if (buildId) {
    const url = `playback/${encodeURIComponent(buildId)}/manifest.json`;
    const shellUrls = new Set(entries.map(entry => assetBase + entry.url.replace(/^\//, '')));
    const player = JSON.parse(await readFile(path.join(root, url), 'utf8')) as { entries: Array<{ url: string }> };
    // Keep the legacy player manifest readable by already-deployed clients,
    // but install its entire closure as part of this release's required shell.
    player.entries = player.entries.filter(entry => !shellUrls.has(entry.url));
    await writeFile(path.join(root, url), JSON.stringify(player));
    entries = [...entries, ...player.entries.map(entry => {
      if (!entry.url.startsWith(assetBase)) throw new Error('invalid_player_asset_base');
      return { url: entry.url.slice(assetBase.length), revision: null };
    }), { url, revision: null }];
  }
  entries = [...new Map(entries.map(entry => [entry.url, entry])).values()];
  const manifest = await Promise.all(entries.map(async entry => {
    const bytes = await readFile(path.join(root, entry.url));
    return { ...entry, url: entry.url === 'index.html' ? '/app/' : assetBase + entry.url.replace(/^\//, ''),
      ...(entry.url === 'index.html' && assetBase !== '/' ? { networkUrl: assetBase + 'index.html' } : {}), revision: entry.revision ?? null,
      integrity: integrity(bytes), bytes: bytes.byteLength, size: bytes.byteLength };
  }));
  await writeFile(path.join(root, 'shell-manifest.json'), JSON.stringify(manifest));
  // Supply hashes for lazy assets to the worker without installing them.
  if (assetBase !== '/' && origins.length) {
    const required = new Set(manifest.map(entry => entry.url));
    const optional = (await readdir(path.join(root, 'assets'))).filter(name =>
      /\.(?:webp|m?js|css|wasm|woff2)$/.test(name) && !required.has(assetBase + 'assets/' + name));
    const lazy = await Promise.all(optional.map(async name => {
      const bytes = await readFile(path.join(root, 'assets', name));
      return { url: assetBase + 'assets/' + name, revision: null, optional: true, size: 0,
        integrity: integrity(bytes), bytes: bytes.byteLength };
    }));
    return { manifest: [...manifest, ...lazy], warnings: [] };
  }
  return { manifest, warnings: [] };
}
