import { useLayoutEffect, useRef, type MouseEvent } from 'react';
import { useHref, useLocation } from 'react-router-dom';

// Request from the link's activation. The route owns cleanup even while the
// lazy piano bundle is loading, or if the user immediately goes back.
export function usePianoDisplay() {
  const { key, pathname } = useLocation();
  const href = useHref(pathname);
  const link = useRef<HTMLAnchorElement>(null);
  const session = useRef<{ target: string; from: string; top: number; release: () => void } | null>(null);

  useLayoutEffect(() => () => session.current?.release(), []);
  useLayoutEffect(() => {
    const current = session.current;
    if (!current || href === current.target) return;
    session.current = null;
    current.release();
    if (key === current.from) {
      link.current?.focus({ preventScroll: true });
      document.documentElement.scrollTop = current.top;
    }
  }, [key, href]);

  function open(event: MouseEvent<HTMLAnchorElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (session.current) return;
    session.current = { target: event.currentTarget.pathname, from: key, top: window.scrollY, release: lockLandscape() };
  }

  return { ref: link, onClick: open };
}

export type PianoLink = ReturnType<typeof usePianoDisplay>;

// Some installed apps can lock directly. If the browser requires fullscreen,
// let the keyboard follow the long edge in CSS without invoking browser UI.
function lockLandscape() {
  const orientation = screen.orientation;
  if (document.fullscreenElement || !orientation?.lock || !orientation.unlock ||
    !matchMedia('(pointer: coarse)').matches) return () => {};
  let closed = false;
  let locked = false;

  function release() {
    closed = true;
    window.removeEventListener('pagehide', release);
    if (!locked) return;
    locked = false;
    try { orientation.unlock(); } catch { /* Already released by the browser. */ }
  }

  async function enter() {
    try {
      await orientation.lock('landscape');
      locked = true;
      if (closed) release();
    } catch { /* The rotated layout needs no orientation lock. */ }
  }

  window.addEventListener('pagehide', release);
  void enter();
  return release;
}
