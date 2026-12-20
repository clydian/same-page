import { createContext, useLayoutEffect, useRef, type MouseEvent } from 'react';
import { useLocation } from 'react-router-dom';

// Request from the link's activation. The route owns cleanup even while the
// lazy piano bundle is loading, or if the user immediately goes back.
export function usePianoDisplay() {
  const { key, pathname } = useLocation();
  const link = useRef<HTMLAnchorElement>(null);
  const session = useRef<{ target: string; from: string; top: number; release: () => void } | null>(null);

  useLayoutEffect(() => () => session.current?.release(), []);
  useLayoutEffect(() => {
    const current = session.current;
    if (!current || pathname === current.target) return;
    session.current = null;
    current.release();
    if (key === current.from) {
      link.current?.focus({ preventScroll: true });
      document.documentElement.scrollTop = current.top;
    }
  }, [key, pathname]);

  function open(event: MouseEvent<HTMLAnchorElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (session.current) return;
    session.current = { target: event.currentTarget.pathname, from: key, top: window.scrollY, release: enterDisplay() };
  }

  return { ref: link, onClick: open };
}

export type PianoLink = ReturnType<typeof usePianoDisplay>;
export const PianoLinkContext = createContext<PianoLink | null>(null);

function enterDisplay() {
  if (document.fullscreenElement) return () => {};
  const root = document.documentElement;
  let closed = false;
  let fullscreen = false;
  let locked = false;

  function release() {
    closed = true;
    window.removeEventListener('pagehide', release);
    document.removeEventListener('fullscreenchange', changed);
    if (locked) {
      locked = false;
      try { screen.orientation.unlock(); } catch { /* Already released by the browser. */ }
    }
    if (fullscreen && document.fullscreenElement === root) void document.exitFullscreen().catch(() => {});
    fullscreen = false;
  }

  function changed() {
    // The browser can leave fullscreen independently of history navigation.
    if (fullscreen && document.fullscreenElement !== root) release();
  }

  async function enter() {
    // A fullscreen app window may have no Fullscreen API element.
    if (!matchMedia('(display-mode: fullscreen)').matches && document.fullscreenEnabled && root.requestFullscreen) {
      try {
        await root.requestFullscreen({ navigationUI: 'hide' });
        fullscreen = document.fullscreenElement === root;
      } catch { /* The keyboard already fits the available viewport. */ }
    }
    if (closed) return release();
    if (!screen.orientation?.lock || !screen.orientation.unlock ||
      !matchMedia('(pointer: coarse)').matches) return;
    try {
      await screen.orientation.lock('landscape');
      locked = true;
      if (closed) release();
    } catch { /* Orientation is optional, including in installed apps. */ }
  }

  document.addEventListener('fullscreenchange', changed);
  window.addEventListener('pagehide', release);
  void enter();
  return release;
}
