import { useState } from "react";

export function useFingerWriting(ownerKey: string) {
  const key = `note-finger-writing:${ownerKey}`;
  const read = () => {
    try { return localStorage.getItem(key) !== "false"; }
    catch { return true; }
  };
  const [state, setState] = useState(() => ({ key, allowed: read() }));
  const allowed = state.key === key ? state.allowed : read();
  const setAllowed = (value: boolean) => {
    setState({ key, allowed: value });
    try { localStorage.setItem(key, String(value)); }
    catch { /* Keep the choice for this editing session. */ }
  };
  return { allowed, setAllowed };
}
