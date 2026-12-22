import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

it('defers the second tab’s module graph only for the same pending bootstrap', async () => {
  const source = readFileSync(new URL('./asset-bootstrap.js', import.meta.url), 'utf8');
  const origin = 'https://app.example', build = 'a'.repeat(40);
  const installing = { scriptURL: origin + '/app/sw.js?assets=' + build };
  const active = { scriptURL: origin + '/app/sw.js' };
  const open = registration => {
    const workers = Object.assign(new EventTarget(), { controller: null, getRegistration: async () => registration });
    const append = vi.fn();
    const document = {
      currentScript: { previousElementSibling: { dataset: { origins: origin } } },
      querySelector: () => ({ content: build }), importNode: vi.fn(), head: { append },
    };
    runInNewContext(source, { document, navigator: { serviceWorker: workers }, location: { origin }, setTimeout });
    return { workers, append };
  };
  vi.useFakeTimers();
  try {
    const tab = open({ installing });
    const older = open({ active });
    await vi.advanceTimersByTimeAsync(100);
    expect(older.append).toHaveBeenCalledOnce();
    expect(tab.append).not.toHaveBeenCalled();
    tab.workers.controller = installing;
    tab.workers.dispatchEvent(new Event('controllerchange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.append).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
