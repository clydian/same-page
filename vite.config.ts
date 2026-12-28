import { websitePages } from "./scripts/website-pages";
import { alphaTab } from "@coderline/alphatab-vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

import { playbackAssets, playbackFontDirectory } from "./scripts/playback-assets";
import { verifyClientScripts } from "./scripts/client-script-budget.ts";
import { shellManifest } from "./scripts/shell-manifest";
import { pdfJsAssets } from "./scripts/pdfjs-assets-plugin.ts";
import { formatBuildVersion } from "./scripts/build-version.mjs";
import { appLaunchPath } from "./src/client/pwa-navigation";

const buildId = process.env.SAME_PAGE_BUILD_ID
  ?? process.env.GITHUB_SHA
  ?? execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();

const builtAt = new Date();
const buildPublishedDate = builtAt.toLocaleDateString("en-CA", { timeZone: "Asia/Shanghai" });
const buildVersion = formatBuildVersion(builtAt);

const buildRunId = process.env.GITHUB_RUN_ID ?? "";

const gemma = (process.env.ASSISTANT_GEMMA || "1") === "1";
const openai = process.env.ASSISTANT_OPENAI === "1";
const assistant = process.env.VITE_SCORE_ASSISTANT === "1" && (gemma || openai);
const dictation = (process.env.ASSISTANT_DICTATION || "1") === "1";

const testState = process.env.SAME_PAGE_TEST_STATE;
const testHeaders = testState ? { "x-same-page-test-server": process.env.SAME_PAGE_TEST_RUN! } : undefined;
// Vite handles development preflights ahead of workerd. HTTPS sibling-host
// browser fixtures need the same exact origins as the Worker (never '*').
const backup2Origin = process.env.VITE_CONNECTION_BACKUP2_ORIGIN ??
  (process.env.VITE_CONNECTION_BACKUP_ORIGIN ? undefined : "https://samepage-vps.clyapps.com");
const testCors = testState && process.env.VITE_CONNECTIONS_ENABLED === "true" ? {
  origin: [process.env.VITE_CONNECTION_PRIMARY_ORIGIN!, process.env.VITE_CONNECTION_BACKUP_ORIGIN!, ...(backup2Origin ? [backup2Origin] : [])], credentials: true,
} : undefined;

const connections = { enabled: process.env.VITE_CONNECTIONS_ENABLED === "true", origins: {
  direct: process.env.VITE_CONNECTION_PRIMARY_ORIGIN ?? "https://samepage.clyapps.com",
  backup: process.env.VITE_CONNECTION_BACKUP_ORIGIN ?? "https://samepage-alt.clyapps.com",
  ...(backup2Origin ? { backup2: backup2Origin } : {}),
} };

export default defineConfig(({ isPreview, command, mode }) => {
  const assetBase = mode !== "website" && command === "build" && process.env.SAME_PAGE_RELEASE_CHANNELS === "1" ? `/_releases/${buildId}/` : "/";
  const site = mode === "website";
  const define = {
    __SAME_PAGE_BUILD_ID__: JSON.stringify(buildId),
    __SAME_PAGE_CONNECTIONS__: JSON.stringify(connections),
    __SAME_PAGE_ASSET_BASE__: JSON.stringify(assetBase),
    __SAME_PAGE_NOTATION_FONT_DIRECTORY__: JSON.stringify(command === "build" ? playbackFontDirectory(buildId, assetBase) : "/font/"),
    "import.meta.env.VITE_SCORE_ASSISTANT": JSON.stringify(command === "build" && assistant ? "1" : "0"),
    __SAME_PAGE_RELEASE_CHANNELS__: JSON.stringify(process.env.SAME_PAGE_RELEASE_CHANNELS === "1"),
    __SAME_PAGE_BUILD_RUN_ID__: JSON.stringify(buildRunId),
    __SAME_PAGE_BUILD_PUBLISHED_DATE__: JSON.stringify(buildPublishedDate),
    __SAME_PAGE_BUILD_VERSION__: JSON.stringify(buildVersion),
  };
  if (site) return {
    base: "/site/", publicDir: false, define,
    build: {
      outDir: "dist/client/site", emptyOutDir: true,
      // Give JS and CSS fresh URLs for browsers that cached immutable octet-stream responses.
      rolldownOptions: { output: {
        entryFileNames: "assets/site-[name]-[hash].js",
        assetFileNames: asset => asset.names.some(name => name.endsWith(".css"))
          ? "assets/site-[name]-[hash][extname]" : "assets/[name]-[hash][extname]",
      } },
    },
    plugins: [react(), {
      name: "website-entry",
      transformIndexHtml: { order: "pre" as const, handler: (html: string) =>
        html.replace("/src/client/main.tsx", "/src/client/website.tsx") },
    }, {
      name: "website-pages",
      writeBundle(options, bundle) {
        const image = (prefix: string) => {
          const file = Object.keys(bundle).find(name => name.startsWith("assets/" + prefix + "-"));
          if (!file) throw new Error("Missing website image: " + prefix);
          return "/site/" + file;
        };
        websitePages(options.dir!, image("choir-devices"), image("reader-bar"), image("personal-layer"));
      },
    }],
  };
  return ({
  base: assetBase,
  // Dedicated workers are new clients. Their entry URLs must be inside the
  // registration scope to start offline, including the PDF and music workers.
  experimental: {
    renderBuiltUrl(file, { hostType, hostId }) {
      if (assetBase !== "/" && hostType === "js" && /^assets\/musicxml-engine-/.test(hostId)
        && /^assets\/(?:alphaTab|prepare)\.worker-[^/]+\.js$/.test(file)) {
        // Keep dedicated workers in /app/ while resolving their release from
        // the engine module.
        const sibling = JSON.stringify(file.slice("assets/".length));
        return { runtime: `"/app" + new URL(${sibling}, import.meta.url).pathname` };
      }
      if (/\.worker-[\w-]+\.m?js$/.test(file)) return "/app" + assetBase + file;
    },
  },
  ...(testState && isPreview ? { root: testState } : {}),
  ...(testState ? { cacheDir: `${testState}/vite-cache`, envDir: testState } : {}),
  server: { headers: testHeaders, ...(testCors ? { cors: testCors } : {}) },
  preview: { headers: testHeaders, ...(testCors ? { cors: testCors } : {}) },
  define,
  build: {
    // Keep the PDF.js highlight cursor in its stylesheet across release roots.
    assetsInlineLimit: file => file.replaceAll("\\", "/").endsWith("/pdfjs-dist/web/images/cursor-editorTextHighlight.svg") ? true : undefined,
    modulePreload: {
      // WebKit can retain a failed modulepreload even across page reloads.
      // Native imports keep the optional player graph recoverable; Vite still
      // loads its CSS. Keep normal preloading for the application shell/routes.
      resolveDependencies: (filename, dependencies, context) => context.hostType === 'js'
        && /(?:^|\/)(?:musicxml-player|musicxml-engine|audio-player)-[^/]+\.js$/.test(filename) ? [] : dependencies,
    },
    // The lazy reader contains the PDF.js display API (about 170 KiB gzip).
    // Keep the warning threshold explicit while the home/auth chunks remain
    // independent and much smaller.
    chunkSizeWarningLimit: 1500,
    rollupOptions: { output: { codeSplitting: { groups: [
      {
        // Rolldown's groups capture dependencies recursively. Claim these pure
        // shared utilities first so appearance and audio cannot pull in the XML engine.
        name: "playback-format", priority: 1,
        test: id => /\/(?:packages\/player|node_modules\/@same-page\/player)\/dist\/(?:preparation-format|notation-size|playback-audio-session)\.js$/.test(id.replaceAll("\\", "/")),
      },
      {
        name: "alphaTab.core", priority: 2, test: /alphatab\/dist\/alphaTab\.core\.mjs$/,
      },
      {
        name: "musicxml-engine",
        test: id => id.replaceAll("\\", "/").includes("/packages/player/dist/") || /node_modules\/(?:@same-page\/player|fflate|saxes|xmlchars)/.test(id),
      },
    ] } } },
  },
  worker: { rolldownOptions: { output: { minify: true } } },
  plugins: [
    command === "build" && playbackAssets(buildId, assetBase),
    pdfJsAssets(),
    // Two dedicated workers import the core concurrently. On cold offline
    // WebKit one import can fail despite a cached core. Let Vite bundle their
    // common entry as one self-contained file. The worklet still shares the page core.
    alphaTab({ webWorkers: false }),
    {
      // Run before Cloudflare's terminal preview middleware; artifact hashing
      // below must still run after all build transforms.
      name: "same-page-preview-test-identity",
      enforce: "pre",
      configurePreviewServer(server) {
        if (testHeaders) server.middlewares.use((_request, response, next) => {
          response.setHeader("x-same-page-test-server", testHeaders["x-same-page-test-server"]);
          next();
        });
      },
    },
    {
      name: "same-page-build-identity",
      enforce: "post",
      transformIndexHtml() {
        return [{ tag: "meta", attrs: { name: "same-page-build-id", content: buildId }, injectTo: "head" }];
      },
      async writeBundle(options, bundle) {
        if (this.environment.name === "client") {
          console.log("Initial JavaScript bytes", verifyClientScripts(bundle));
        }
        // Read final disk bytes after Vite's preload/import rewrites.
        const output = options.dir!;
        const scripts = Object.fromEntries(await Promise.all(Object.values(bundle)
          .filter((entry) => /\.(?:m?js)$/.test(entry.fileName))
          .map(async (entry) => [`${assetBase}${entry.fileName}`, createHash("sha256")
            .update(await readFile(path.join(output, entry.fileName))).digest("hex")])));
        await writeFile(path.join(output, "build.json"), `${JSON.stringify({ buildId, assetBase, version: buildVersion, builtAt: builtAt.toISOString(), runId: buildRunId, scripts })}\n`);
      },
    },
    react(),
    cloudflare(testState ? {
      persistState: { path: testState }, inspectorPort: false, remoteBindings: false,
    } : command === "build" && assistant ? {
      config: (config) => ({
        ...(gemma || dictation ? { ai: { binding: "AI" } } : {}),
        vars: {
          ...config.vars,
          ASSISTANT_ENABLED: "1",
          ASSISTANT_OPENAI: openai ? "1" : "0",
          ASSISTANT_MODEL: process.env.ASSISTANT_MODEL ?? "",
          ASSISTANT_COMPACTION: process.env.ASSISTANT_COMPACTION ?? "0",
          ASSISTANT_GEMMA: gemma ? "1" : "0",
          ASSISTANT_DICTATION: dictation ? "1" : "0",
          ASSISTANT_DAILY_POINTS: process.env.ASSISTANT_DAILY_POINTS ?? "",
        },
      }),
      remoteBindings: false,
    } : {}),
    VitePWA({
      base: "/",
      scope: appLaunchPath,
      manifestFilename: "manifest.webmanifest",
      registerType: "prompt",
      injectRegister: false,
      strategies: "injectManifest",
      srcDir: "service-worker",
      filename: "sw.ts",
      includeManifestIcons: false,
      manifest: {
        name: "合谱 · Same Page",
        short_name: "合谱",
        description: "合唱乐谱与排练笔记",
        theme_color: "#f8faf9",
        background_color: "#f8faf9",
        display: "standalone",
        id: "/",
        scope: appLaunchPath,
        start_url: appLaunchPath,
        share_target: {
          action: "/app/tools/share",
          method: "POST",
          enctype: "multipart/form-data",
          params: { title: "title", text: "text", url: "url" },
        },
        shortcuts: [{ name: "音高仪", url: "/app/tools/pitch-monitor" }],
        icons: [
          {
            src: assetBase + "icon-192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any",
          },
          {
            src: assetBase + "icon-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
          },
          {
            src: assetBase + "icon-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      injectManifest: {
        manifestTransforms: [entries => shellManifest(entries, undefined, buildId, assetBase, connections.enabled ? Object.values(connections.origins) : [])],
        globPatterns: ["**/*.{js,mjs,wasm,css,html,ico,png,webp,woff2,webmanifest}"],
        // shellManifest explicitly adds the complete playback closure, including
        // versioned fonts/soundfont. Cache the PDF material viewer for cold
        // offline opens. Leave editors and unused originals on demand.
        // The validation helper is a static dependency of offline practice.
        // The separate validation worker remains on demand.
        globIgnores: [
          "playback/**", "third-party/**", "**/admin-*",
          "**/score-assistant-*", "**/assistant-markdown-*", "assets/KaTeX_*.woff2",
          "assets/*-animation-*.webp", "**/musicxml-*", "**/prepare.worker-*",
          "**/alphaTab.*", "font/**", "soundfont/**",
          "**/markdown-editor-*", "**/markdown-attachment-*", "**/attachment-dialog-*",
        ],
        // PDF.js' worker is slightly larger than Workbox's 2 MiB default.
        // It is required to open a verified offline PDF, so keep it in the
        // application-shell precache rather than making offline claims depend
        // on whether the reader happened to load while online before.
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
      },
    }),
  ],
});
});
