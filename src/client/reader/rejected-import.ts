// WebKit 26 and older Chromium can remember a rejected import until navigation.
// Only reuse the exact module Vite preloaded in this release's asset directory.
export function freshModuleUrl(entryName: RegExp) {
  const base = new URL(/* @vite-ignore */ ".", import.meta.url).href;
  const entry = Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]'))
    .find(({ href }) => href.startsWith(base) && entryName.test(href.slice(base.length)));
  return entry && entry.href + "?retry=" + crypto.randomUUID();
}
