import { useEffect, useState } from "react";

export function useReaderHint(key: string, enabled: boolean) {
  const [visible, setVisible] = useState(() => {
    try { return localStorage.getItem(key) !== "true"; } catch { return true; }
  });
  useEffect(() => {
    if (!enabled || !visible) return;
    try { localStorage.setItem(key, "true"); } catch { /* Optional device preference. */ }
    const timer = window.setTimeout(() => setVisible(false), 5000);
    return () => window.clearTimeout(timer);
  }, [key, enabled, visible]);
  return enabled && visible;
}
