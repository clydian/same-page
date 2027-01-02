import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { Bulletin } from "../../shared/announcements";
import { diagnosticFetch } from "../diagnostics/diagnostics";
import { announcementStore } from "./cache";

type Problem = "failed" | "login" | "revoked" | "forbidden" | "conflict";
export function useAnnouncements(user: string, drive: string, writable: boolean, all: boolean) {
  const store = useMemo(() => announcementStore(user, drive), [user, drive]);
  const [data, setData] = useState<Bulletin | null>(null);
  const [issue, setIssue] = useState<Problem>();
  const [busy, setBusy] = useState(false);
  const current = useRef<AbortController | null>(null);
  const saving = useRef(false);
  const [epoch, setEpoch] = useState<string>();

  useEffect(() => {
    const subscription = store.changes().subscribe({
      next: (snapshot) => {
        setEpoch(snapshot.epoch);
        setData(snapshot.data);
      },
      error: () => {
        setData(null);
        setIssue("failed");
      },
    });
    return () => {
      subscription.unsubscribe();
      current.current?.abort();
    };
  }, [store]);

  const request = useCallback(
    async (change?: object, history = all, lock = Boolean(change)) => {
      if (!writable || saving.current) return false;
      current.current?.abort();
      const controller = new AbortController();
      current.current = controller;
      const { signal } = controller;
      if (lock) {
        saving.current = true;
        setBusy(true);
      }
      try {
        const before = await store.read();
        signal.throwIfAborted();
        const query = before.data?.history ? "?historyVersion=" + before.data.version : history ? "?all=1" : "";
        const response = await diagnosticFetch(
          "/api/choirs/" + encodeURIComponent(drive) + "/announcements" + query,
          {
            method: change ? "POST" : "GET",
            headers: { "X-Same-Page-Owner-User-Id": user, "Content-Type": "application/json" },
            body: change ? JSON.stringify(change) : undefined,
            signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
          },
        );
        if (!response.ok) {
          const error = ((await response.json().catch(() => null)) as { error?: string } | null)?.error;
          signal.throwIfAborted();
          if (response.status === 403 && error === "announcement_access_revoked") {
            setData(null);
            setIssue("revoked");
            await store.revoke(before.epoch);
          } else if (error === "login") {
            setIssue("login");
          } else if (error === "forbidden") {
            setIssue("forbidden");
          } else if (error === "conflict") {
            setIssue("conflict");
            return "conflict" as const;
          } else setIssue("failed");
          return false;
        }
        const fresh = (await response.json()) as Bulletin;
        if (!Array.isArray(fresh.items)) throw Error("invalid response");
        signal.throwIfAborted();
        const accepted = await store.commit(before.epoch, fresh, Boolean(query), signal);
        if (!accepted) return false;
        signal.throwIfAborted();
        setIssue(undefined);
        return accepted;
      } catch {
        if (!signal.aborted) setIssue("failed");
        return false;
      } finally {
        if (lock) {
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
  return { data, epoch, issue, busy, request };
}
