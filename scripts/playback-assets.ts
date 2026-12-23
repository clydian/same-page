import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Plugin } from 'vite';

// alphaTab CoreSettings.buildDefaultSmuflFontSources uses these three formats.
// Keep server-side legacy files; only the new optional offline manifest narrows.
const playbackFonts = new Set(['Bravura.woff2', 'Bravura.woff', 'Bravura.otf']);
const playbackDirectory = (buildId: string) => `playback/${encodeURIComponent(buildId)}/`;
export const playbackFontDirectory = (buildId: string, assetBase: string) => `${assetBase}${playbackDirectory(buildId)}font/`;

// Both alphaTab entry points import the same core. Use the library's own
// environment detection so the dedicated worker and AudioWorklet can share
// one immutable module without changing either initialization sequence.
export function playbackWorker(): Plugin {
  return {
    name: 'same-page-playback-worker', enforce: 'pre',
    transform(code, id) {
      if (!/\/alphatab\/dist\/alphaTab\.worker\.mjs$/.test(id.replaceAll('\\', '/'))) return;
      const init = 'alphaTab.Environment.initializeWorker();';
      if (!code.includes(init)) throw new Error('player_worker_contract_changed');
      return code.replace(init, `if (alphaTab.Environment.isRunningInAudioWorklet) {
        alphaTab.Environment.initializeAudioWorklet();
      } else { ${init} }`);
    },
  };
}

// Give each build immutable resource URLs for offline playback. Match Vite's
// real workspace path as well as the installed package path.
export function playbackAssets(buildId: string, assetBase = "/"): Plugin {
  const base = playbackDirectory(buildId);
  return {
    name: 'same-page-playback-assets', enforce: 'pre',
    transform(code, id) {
      if (/\/alphatab\/dist\/alphaTab\.mjs$/.test(id.replaceAll('\\', '/'))) {
        return code.replace('./alphaTab.worklet.mjs', './alphaTab.worker.mjs');
      }
      if (!/\/(?:packages\/player|node_modules\/@same-page\/player)\/dist\/session\.js$/.test(id.replaceAll('\\', '/'))) return;
      if (!code.includes("'/font/'") || !code.includes("'/soundfont/sonivox.sf2'")) throw new Error('player_resource_contract_changed');
      if (assetBase === `/_releases/${buildId}/`) {
        // Read the owning module's release, even when another tab selects a new channel.
        const root = "new URL(import.meta.url).pathname.split('/')[2]";
        const playback = `('/_releases/' + ${root} + '/playback/' + ${root} + '/')`;
        return code.replace("'/font/'", playback + " + 'font/'")
          .replace("'/soundfont/sonivox.sf2'", playback + " + 'soundfont/sonivox.sf2'");
      }
      return code.replace("'/font/'", JSON.stringify(playbackFontDirectory(buildId, assetBase))).replace("'/soundfont/sonivox.sf2'", JSON.stringify(`${assetBase}${base}soundfont/sonivox.sf2`));
    },
    async writeBundle(options, bundle) {
      const root = options.dir!;
      if (!Object.keys(bundle).some(name => /musicxml-player-.*\.js$/.test(name))) return;
      const files = new Set<string>();
      const add = (name: string) => {
        if (files.has(name)) return;
        files.add(name);
        const entry = bundle[name];
        if (entry?.type === 'chunk') {
          for (const dependency of entry.imports) add(dependency);
          for (const css of (entry as typeof entry & { viteMetadata?: { importedCss?: Set<string> } }).viteMetadata?.importedCss ?? []) add(css);
        }
      };
      for (const name of Object.keys(bundle)) if (/musicxml-player-|audio-player-|musicxml-engine-|prepare\.worker-|alphaTab\./.test(name)) add(name);
      for (const directory of ['font', 'soundfont']) {
        const dest = path.join(root, base, directory);
        await mkdir(dest, { recursive: true });
        await cp(path.join(root, directory), dest, { recursive: true });
        for (const file of await readdir(dest)) {
          if (directory === 'font' ? playbackFonts.has(file) : !file.endsWith('.txt') && !file.endsWith('.sf3')) files.add(`${base}${directory}/${file}`);
        }
      }
      const entries = await Promise.all([...files].sort().map(async url => {
        const bytes = await readFile(path.join(root, url));
        return { url: `${assetBase}${url}`, bytes: bytes.length, integrity: `sha256-${createHash('sha256').update(bytes).digest('base64')}` };
      }));
      await writeFile(path.join(root, base, 'manifest.json'), JSON.stringify({ buildId, entries }));
    },
  };
}
