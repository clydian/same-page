import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { canAcceptUpdate, canApplyUpdate, holdUpdate, noteUpdateInteraction, setUpdateRoute } from './update-safety';

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  setUpdateRoute('/about');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it.each([0, Date.UTC(2026, 9, 28)])('requires a full idle second using one clock, starting at %s', now => {
  vi.setSystemTime(now);
  noteUpdateInteraction();
  expect(canApplyUpdate()).toBe(false);
  vi.advanceTimersByTime(999);
  expect(canApplyUpdate()).toBe(false);
  vi.advanceTimersByTime(1);
  expect(canApplyUpdate()).toBe(true);
  noteUpdateInteraction();
  expect(canApplyUpdate()).toBe(false);
  vi.advanceTimersByTime(999);
  expect(canApplyUpdate()).toBe(false);
  vi.advanceTimersByTime(1);
  expect(canApplyUpdate()).toBe(true);
});

it('manual requests bypass idle time but keep task and hidden-page safety', () => {
  expect(canApplyUpdate(true)).toBe(true);
  const release = holdUpdate();
  try { expect(canApplyUpdate(true)).toBe(false); }
  finally { release(); }
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  expect(canApplyUpdate(true)).toBe(false);
  expect(canAcceptUpdate(true)).toBe(true);
});

it('lets an idle asset-only install guide vote without reloading it or bypassing work', () => {
  setUpdateRoute('/install');
  expect(canAcceptUpdate(false, true)).toBe(false);
  vi.advanceTimersByTime(1000);
  expect(canAcceptUpdate(false, true)).toBe(true);
  expect(canAcceptUpdate()).toBe(false);
  expect(canApplyUpdate(true)).toBe(false);
  const release = holdUpdate();
  try { expect(canAcceptUpdate(true, true)).toBe(false); }
  finally { release(); }
});

it('allows idle browsing in both workspaces without admitting active tools or arbitrary descendants', () => {
  for (const scope of ['', '/choirs/demo']) {
    for (const page of ['mine', 'mine/product', 'tools', 'tools/music-glossary', 'drives']) {
      setUpdateRoute(scope + '/' + page);
      vi.advanceTimersByTime(1000);
      expect(canApplyUpdate(), page).toBe(true);
    }
    for (const page of ['tools/pitch-monitor', 'tools/metronome', 'tools/piano', 'mine/unknown']) {
      setUpdateRoute(scope + '/' + page);
      expect(canAcceptUpdate(true), page).toBe(false);
    }
  }
  for (const page of ['scores/id', 'sight-singing', 'rhythm', 'tools/transcription', 'settings', 'materials/id/edit']) {
    setUpdateRoute('/choirs/demo/' + page);
    expect(canAcceptUpdate(true), page).toBe(false);
  }
});

it('blocks even a manual vote while a folder has unfinished work', () => {
  setUpdateRoute('/choirs/demo/materials/folder');
  vi.advanceTimersByTime(1000);
  const editor = document.createElement('div');
  editor.dataset.updateBusy = 'true';
  document.body.append(editor);
  try { expect(canAcceptUpdate(true)).toBe(false); }
  finally { editor.remove(); }
  expect(canApplyUpdate()).toBe(true);
});
