import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { precacheBudgetBytes, verifyPrecache } from "./verify-precache.mjs";
import { pdfJsDecoderFiles, pdfJsLicenseFiles, pdfJsWasmDirectory } from "../src/shared/pdfjs-assets.ts";

it("rejects leaked design sources, missing offline dependencies and oversized or eager precaches", async () => {
  const temporary = await mkdtemp(path.join(tmpdir(), "precache-audit-"));
  const output = path.join(temporary, "published"), design = path.join(temporary, "design");
  try {
    await mkdir(output); await mkdir(design);
    await writeFile(path.join(design, "original.png"), "design pixels");
    const viewer = ["assets/pdf-preview-test.js", "assets/pdf-preview-test.css", "assets/pdf_viewer-test.js"];
    const player = ["assets/alphaTab.worker-test.js", "assets/alphaTab.worklet-test.js", "assets/alphaTab.core-test.js", "assets/musicxml-player-test.js", "assets/audio-player-test.js", "assets/prepare.worker-test.js", "playback/test/font/Bravura.woff2", "playback/test/soundfont/sonivox.sf2"];
    const required = ["index.html", "favicon-32.png", "apple-touch-icon.png", "icon-192.png", "icon-512.png", "icon-maskable-512.png", "pdf.worker-current.mjs", "playback/test/manifest.json", ...player, ...viewer];
    const decoders = pdfJsDecoderFiles.map(name => pdfJsWasmDirectory + name);
    await mkdir(path.join(output, pdfJsWasmDirectory), { recursive: true });
    for (const name of [...decoders, ...pdfJsLicenseFiles.map(name => pdfJsWasmDirectory + name)]) await writeFile(path.join(output, name), "decoder asset");
    await mkdir(path.join(output, 'assets'));
    await mkdir(path.join(output, 'site'));
    await writeFile(path.join(output, 'site/banner.webp'), 'website only');
    await mkdir(path.join(output, 'playback/test/font'), { recursive: true });
    await mkdir(path.join(output, 'playback/test/soundfont'), { recursive: true });
    for (const file of required) await writeFile(path.join(output, file), "runtime asset");
    const { createHash } = await import('node:crypto');
    const playerEntries = await Promise.all(player.map(async url => {
      const data = /alphaTab\.worklet/.test(url) ? 'import "./alphaTab.core-test.js"' : 'runtime asset';
      await writeFile(path.join(output, url), data);
      return {url:'/'+url, bytes:data.length, integrity:'sha256-'+createHash('sha256').update(data).digest('base64')};
    }));
    await writeFile(path.join(output, 'playback/test/manifest.json'), JSON.stringify({buildId:'test',entries:playerEntries}));
    const { shellManifest } = await import('./shell-manifest.ts');
    const assetBase = `/_releases/${'a'.repeat(40)}/`;
    const { manifest: shell } = await shellManifest([...required, ...decoders].map(url => ({ url })), output, undefined, assetBase);
    const shellFile = path.join(output, "shell-manifest.json");
    const worker = entries => `const manifest=${JSON.stringify(entries, ["bytes", "integrity", "networkUrl", "revision", "url"])};`;
    await writeFile(path.join(output, "sw.js"), worker(shell));
    await expect(verifyPrecache(output, design)).resolves.toMatchObject({ entries: required.length + decoders.length });
    const missing = assetBase + viewer[0];
    await writeFile(path.join(output, "sw.js"), worker(shell.filter(entry => entry.url !== missing)));
    await expect(verifyPrecache(output, design)).rejects.toThrow(`Shell entry not injected: ${missing}`);
    await writeFile(path.join(output, "sw.js"), worker(shell.map(entry => entry.url === "/app/" ? { ...entry, networkUrl: undefined } : entry)));
    await expect(verifyPrecache(output, design)).rejects.toThrow("Shell entry not injected: /app/");
    await rm(shellFile);
    const manifest = files => `precacheAndRoute([${files.map(url => `{url:"${url}",revision:null}`).join(",")}])`;
    await writeFile(path.join(output, "sw.js"), manifest([...required, ...decoders]));
    await expect(verifyPrecache(output, design)).resolves.toMatchObject({ entries: required.length + decoders.length });
    const workerFile = path.join(output, "assets/alphaTab.worker-test.js");
    await writeFile(workerFile, 'import "./alphaTab.core-test.js"');
    await expect(verifyPrecache(output, design)).rejects.toThrow("alphaTab worker must bundle its core");
    await writeFile(workerFile, "runtime asset");
    await writeFile(path.join(output, viewer[1]), "a{cursor:url(/_releases/version/assets/cursor.svg),text}");
    await expect(verifyPrecache(output, design)).rejects.toThrow("PDF preview CSS must be independent");
    await writeFile(path.join(output, viewer[1]), "runtime asset");
    for (const asset of viewer) {
      await writeFile(path.join(output, "sw.js"), manifest([...required.filter(file => file !== asset), ...decoders]));
      await expect(verifyPrecache(output, design)).rejects.toThrow("Offline PDF material viewer not precached");
    }
    await mkdir(path.join(output, "third-party/alphatab"), { recursive: true });
    await writeFile(path.join(output, "third-party/alphatab/source.json"), "source manifest");
    await writeFile(path.join(output, "sw.js"), manifest([...required, ...decoders, "third-party/alphatab/source.json"]));
    await expect(verifyPrecache(output, design)).rejects.toThrow("Third-party sources must remain on demand");
    await writeFile(path.join(output, "sw.js"), manifest([...required, ...decoders]));
    await writeFile(path.join(output, "sw.js"), manifest([...required.filter(file=>!file.includes('musicxml-player-test')), ...decoders]));
    await expect(verifyPrecache(output, design)).rejects.toThrow('Playback resource not precached');
    await writeFile(path.join(output, "sw.js"), manifest([...required, ...decoders]));
    const uniqueReport = await verifyPrecache(output, design);
    for (const asset of ["score-assistant-test.js", "assistant-markdown-test.js", "assistant-markdown-test.css", "KaTeX_Main-Regular-test.woff2"]) {
      await writeFile(path.join(output, "assets", asset), "optional");
      await writeFile(path.join(output, "sw.js"), manifest([...required, ...decoders, "assets/" + asset]));
      await expect(verifyPrecache(output, design)).rejects.toThrow("Online assistant must load on demand");
    }
    for (const name of ["choir-devices", "degrees", "loop"]) {
      await writeFile(path.join(output, "sw.js"), manifest([...required, ...decoders, "assets/" + name + "-test.webp"]));
      await expect(verifyPrecache(output, design)).rejects.toThrow("Website illustrations must stay out of the app shell");
    }
    await writeFile(path.join(output, "sw.js"), manifest([...required, ...decoders, ...required]));
    await expect(verifyPrecache(output, design)).resolves.toEqual(uniqueReport);
    const animation = "shared-layers-animation-current.webp";
    await writeFile(path.join(output, animation), "animation pixels");
    await writeFile(path.join(output, "sw.js"), manifest([...required, ...decoders, animation]));
    await expect(verifyPrecache(output, design)).rejects.toThrow("Homepage animations must remain on demand");
    const illustration = "shared-layers-current.webp";
    await writeFile(path.join(output, illustration), "static pixels");
    await writeFile(path.join(output, "sw.js"), manifest([...required, ...decoders]));
    await expect(verifyPrecache(output, design)).rejects.toThrow("Static illustration not precached");
    await writeFile(path.join(output, "sw.js"), manifest([...required, ...decoders, illustration]));
    await expect(verifyPrecache(output, design)).resolves.toHaveProperty("budgetBytes", precacheBudgetBytes);
    await writeFile(path.join(output, "index.html"), Buffer.alloc(precacheBudgetBytes));
    await expect(verifyPrecache(output, design)).rejects.toThrow("Precache exceeds byte budget");
    await writeFile(path.join(output, "index.html"), "runtime asset");
    await rm(path.join(output, illustration));
    for (const decoder of decoders) {
      await writeFile(path.join(output, "sw.js"), manifest([...required, ...decoders.filter(name => name !== decoder)]));
      await expect(verifyPrecache(output, design)).rejects.toThrow("PDF decoder not precached");
    }
    await writeFile(path.join(output, "sw.js"), manifest([...required, ...decoders]));
    await writeFile(path.join(output, "renamed.png"), "design pixels");
    await expect(verifyPrecache(output, design)).rejects.toThrow("Design source published");
    await rm(path.join(output, "renamed.png"));
    await writeFile(path.join(output, "sw.js"), manifest(required.filter(file => !file.startsWith("pdf.worker"))));
    await expect(verifyPrecache(output, design)).rejects.toThrow("PDF worker not precached");
  } finally { await rm(temporary, { recursive: true, force: true }); }
});
