import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { Bulletin } from "../../shared/announcements";
import { diagnosticFetch } from "../diagnostics/diagnostics";
import { announcementStore } from "./cache";

type Problem = "failed" | "login" | "revoked" | "conflict";
export function useAnnouncements(user: string, drive: string, writable: boolean, all: boolean) {
  const store = useMemo(() => announcementStore(user, drive), [user, drive]);
  const [data, setData] = useState<Bulletin | null>(null);
  const [issue, setIssue] = useState<Problem>();
  const [busy, setBusy] = useState(false);
  const current = useRef<AbortController | null>(null);
  const saving = useRef(false);
  const received = useRef(false);

  useEffect(() => {
    const local = new AbortController();
    void store(local.signal)
      .then((saved) => {
        if (!local.signal.aborted && !received.current) setData(saved);
      })
      .catch(() => {});
    return () => {
      local.abort();
      current.current?.abort();
    };
  }, [store]);

  const request = useCallback(
    async (change?: object, history = all) => {
      if (!writable || saving.current) return false;
      current.current?.abort();
      const controller = new AbortController();
      current.current = controller;
      const { signal } = controller;
      if (change) {
        saving.current = true;
        setBusy(true);
      }
      try {
        const url = "/api/choirs/" + encodeURIComponent(drive) + "/announcements";
        const response = await diagnosticFetch(url + (history ? "?all=1" : ""), {
          method: change ? "POST" : "GET",
          headers: { "X-Same-Page-Owner-User-Id": user, "Content-Type": "application/json" },
          body: change ? JSON.stringify(change) : undefined,
          signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        });
        if (!response.ok) {
          const error = ((await response.json().catch(() => null)) as { error?: string } | null)?.error;
          signal.throwIfAborted();
          if (error === "announcement_access_revoked") {
            received.current = true;
            setData(null);
            setIssue("revoked");
            await store(new AbortController().signal, null).catch(() => {});
          } else if (error === "login") {
            setIssue("login");
          } else if (error === "forbidden" || error === "conflict") {
            setIssue("conflict");
          } else setIssue("failed");
          return false;
        }
        const fresh = (await response.json()) as Bulletin;
        if (!Array.isArray(fresh.items)) throw Error("invalid response");
        signal.throwIfAborted();
        received.current = true;
        const saved = await store(signal, fresh).catch(() => null);
        signal.throwIfAborted();
        setData(saved ?? fresh);
        setIssue(undefined);
        return true;
      } catch {
        if (!signal.aborted) setIssue("failed");
        return false;
      } finally {
        if (change) {
          saving.current = false;
          setBusy(false);
        }
      }
    },
    [drive, user, store, writable, all],
  );
  const refresh = useEffectEvent(() => {
    void request();
  });
  useEffect(() => {
    const wake = () => refresh();
    wake();
    window.addEventListener("focus", wake);
    return () => {
      window.removeEventListener("focus", wake);
      if (!saving.current) current.current?.abort();
    };
  }, [writable]);
  return { data, issue, busy, request };
}
