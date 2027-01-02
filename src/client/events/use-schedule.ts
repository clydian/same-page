import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DriveEvent, Mark, MarkChange, Participant, RecentSchedule, Schedule } from "../../shared/events";
import { displaySchedule } from "./agenda";
import { membershipEpoch } from "../platform/membership-epoch";
import { rememberDriveAccessRevoked } from "../score-library/local-drive-directory";
import { eventCacheKeys } from "./cache-keys";
import { localDatabase } from "../platform/local-database";
import {
  authenticatedLocalOwnerKey,
  captureLocalWorkspaceSession,
  createLocalWorkspace,
  withLocalWorkspaceTransaction,
} from "../platform/local-workspace";
import { diagnosticFetch } from "../diagnostics/diagnostics";

type Pending = MarkChange & { actor: string };
type Issue = "failed" | "conflict" | "login" | "revoked" | "storage";
function storage(user: string, drive: string) {
  const owner = authenticatedLocalOwnerKey(user);
  // A discarded render must not start a database transaction. Capture once
  // inside the first awaited operation and retain its session fence for all writes.
  let session: ReturnType<typeof captureLocalWorkspaceSession> | undefined;
  const scope = () => session ??= captureLocalWorkspaceSession(createLocalWorkspace(owner, drive, "events"));
  let generation: Promise<string> | undefined;
  const epoch = () => generation ??= membershipEpoch(owner, drive);
  const run = async <T>(apply: () => Promise<T>) => withLocalWorkspaceTransaction(await scope(), "rw", [], apply);
  const [key, recentKey] = eventCacheKeys(owner, drive);
  const prefix = JSON.stringify(["event-mark", owner, drive]).slice(0, -1) + ",";
  const db = localDatabase.system;
  const full = async () => JSON.parse((await db.get(key))?.value ?? "null") as Schedule | null;
  const card = async () => JSON.parse((await db.get(recentKey))?.value ?? "null") as RecentSchedule | null;
  const pending = async () => (await db.where("key").startsWith(prefix).toArray()).map((r) => JSON.parse(r.value) as Pending);
  return {
    epoch,
    revoke: async () => rememberDriveAccessRevoked(await scope(), undefined, await epoch()),
    readFull: () => run(full),
    read: (home: boolean) =>
      run(async () => {
        const recent = await card();
        const expired = recent?.refreshAt != null && recent.refreshAt <= Date.now();
        const data = !home || !recent || expired ? await full() : null;
        const queue = await pending();
        return { data, recent, queue };
      }),
    cache: async (data: Schedule | RecentSchedule | null, signal: AbortSignal) =>
      withLocalWorkspaceTransaction(await scope(), "rw", [localDatabase.driveDirectories], async () => {
        if (await epoch() !== await membershipEpoch(owner, drive)) throw new Error("membership_changed");
        const directory = await localDatabase.driveDirectories.get(JSON.stringify([owner, drive]));
        signal.throwIfAborted();
        if (!data || !directory?.membership || directory.accessRevoked) {
          await db.bulkDelete([key, recentKey]);
        } else if ("events" in data) {
          await db.put({ key, value: JSON.stringify(data) });
          // A slower full read in another tab may predate the Home card.
          const recent = await card();
          const event = recent?.event;
          const match = event && data.events.find((e) => e.id === event.id);
          if (match && !match.cancelled && event?.actor === data.actor &&
              event.revision != null && match.revision < event.revision) return recent;
          await db.delete(recentKey);
        } else {
          await db.put({ key: recentKey, value: JSON.stringify(data) });
        }
      }),
    add: (change: Pending) => run(async () => {
      // A correction gets its own receipt but must keep the original optimistic
      // locks. Replace the old operation atomically, even across rapid taps.
      const previous = (await pending())
        .find((p) => p.actor === change.actor && p.id === change.id && p.member === change.member);
      if (previous) {
        change.revision = previous.revision;
        change.version = previous.version;
        await db.delete(prefix + previous.op);
      }
      await db.put({ key: prefix + change.op, value: JSON.stringify(change) });
      return previous?.op;
    }),
    remove: (change: Pending) => run(() => db.delete(prefix + change.op)),
  };
}
export function useSchedule(user: string, drive: string, writable: boolean, homeNow?: number) {
  const home = homeNow !== undefined;
  const store = useMemo(() => storage(user, drive), [user, drive]);
  const [recent, setRecent] = useState<RecentSchedule | null>(null);
  const [data, setData] = useState<Schedule | null>(null),
    [queue, setQueue] = useState<Pending[]>([]);
  const [issue, setIssue] = useState<Issue>(),
    [unconfirmed, setUnconfirmed] = useState(false),
    [created, setCreated] = useState<string>(),
    [busy, setBusy] = useState(false),
    [tick, retry] = useState(0);
  const [conflicts, setConflicts] = useState<string[]>([]);
  const refresh = useCallback(() => retry((i) => i + 1), []);
  const loaded = useRef(false);
  // A confirmed snapshot can serve several consecutive marks. Revalidate on
  // mount, focus, reconnect and explicit changes, never upload from cache alone.
  const verified = useRef<{ tick: number; data: Schedule } | null>(null);
  const url = "/api/choirs/" + encodeURIComponent(drive) + "/events";
  const request = useCallback(
    async (body?: unknown, signal?: AbortSignal, summary = false) => {
      if (!body) await store.epoch();
      signal?.throwIfAborted();
      const res = await diagnosticFetch(summary ? url + "?recent=1" : url, {
        method: body ? "POST" : "GET",
        body: body ? JSON.stringify(body) : undefined,
        headers: { "Content-Type": "application/json", "X-Same-Page-Owner-User-Id": user },
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        const error = (await res.json().catch(() => null)) as { error?: string } | null;
        if (res.status === 403 && error?.error === "event_access_revoked") {
          await store.revoke().catch(() => {});
          throw new Error("revoked");
        }
        throw new Error(error?.error === "login" ? "login" : res.status === 409 ? "conflict" : "failed");
      }
      if (body && res.status !== 204) throw new Error("failed");
      return res;
    },
    [url, user, store],
  );
  useEffect(() => {
    let alive = true;
    void store
      .read(home)
      .then(({ data, recent, queue }) => {
        if (alive) {
          if (!loaded.current) {
            setData(data);
            setRecent(recent);
          }
          if (queue.length) setQueue((current) => [...queue, ...current.filter((c) => !queue.some((saved) => saved.op === c.op))]);
        }
      })
      .catch(() => {
        if (alive) setIssue("storage");
      });
    return () => {
      alive = false;
    };
  }, [store, home]);
  useEffect(() => {
    const wake = () => refresh();
    // On Home the writable transition already starts the reconnect read.
    if (!home) window.addEventListener("online", wake);
    window.addEventListener("focus", wake);
    return () => {
      window.removeEventListener("online", wake);
      window.removeEventListener("focus", wake);
    };
  }, [refresh, home]);
  const expired = homeNow !== undefined && !data && recent?.refreshAt != null && homeNow >= recent.refreshAt;
  useEffect(() => {
    if (expired) refresh();
  }, [expired, refresh]);
  // The card can expire while Home stays open. Fall back to the full
  // snapshot only when needed, without restoring or verifying marks again.
  useEffect(() => {
    if (!expired || (writable && issue !== "failed")) return;
    let alive = true;
    void store.readFull().then((snapshot) => {
      if (alive && snapshot) {
        setData(snapshot);
      }
    }).catch(() => {
      if (alive) setIssue("storage");
    });
    return () => {
      alive = false;
    };
  }, [expired, writable, issue, store]);
  const forget = useCallback(
    async (change: Pending) => {
      await store.remove(change);
      setQueue((q) => q.filter((item) => item.op !== change.op));
    },
    [store],
  );
  useEffect(() => {
    if (!writable) {
      verified.current = null;
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const cache = (snapshot: Schedule | RecentSchedule) => store.cache(snapshot, signal).catch((error) => {
      if (error instanceof Error && error.message === "membership_changed") throw new Error("revoked");
      if (!signal.aborted) setIssue("storage");
    });
    const read = async () => {
      // Pending marks always need a fresh full snapshot to confirm authority and versions.
      // Older Workers ignore ?recent=1 and return the ordinary schedule.
      const summary = home && !queue.length;
      const result = (await (await request(undefined, signal, summary)).json()) as Schedule | RecentSchedule;
      signal.throwIfAborted();
      if (!("events" in result)) {
        if (!summary || !("event" in result)) throw new Error("failed");
        // Commit the small card before exposing its link. Navigating to the
        // detail unmounts Home and aborts outstanding cache transactions.
        await cache(result);
        signal.throwIfAborted();
        loaded.current = true;
        verified.current = null;
        setRecent(result);
        setData(null);
        return null;
      }
      const newer = await cache(result);
      signal.throwIfAborted();
      setRecent(newer ?? null);
      loaded.current = true;
      verified.current = { tick, data: result };
      setData(result);
      setCreated(undefined);
      return result;
    };
    let timer: number | undefined;
    async function sync() {
      try {
        const result = verified.current?.tick === tick ? verified.current.data : await read();
        signal.throwIfAborted();
        setIssue(undefined);
        if (!result?.take) return;
        const blocked: string[] = [],
          accepted: Pending[] = [];
        for (const change of queue) {
          if (change.actor !== result.actor) {
            blocked.push(change.op);
            continue;
          }
          try {
            await request(change, signal);
            signal.throwIfAborted();
            accepted.push(change);
          } catch (error) {
            if (error instanceof Error && error.message === "conflict") blocked.push(change.op);
            else throw error;
          }
        }
        if (signal.aborted) return;
        setConflicts(blocked);
        if (blocked.length) await read();
        else if (accepted.length) {
          // Write-through only after the Worker confirms each row version. A repeated
          // receipt cannot roll back a newer observation made in another tab.
          const updates = new Map(accepted.map((c) => [JSON.stringify([c.id, c.member]), c]));
          const next = {
            ...result,
            events: result.events.map((e) => ({
              ...e,
              people: e.people.map((p) => {
                const c = updates.get(JSON.stringify([e.id, p.member]));
                return c && p.version === c.version ? { ...p, mark: c.mark, version: p.version + 1 } : p;
              }),
            })),
          };
          verified.current = { tick, data: next };
          setData(next);
          await cache(next);
        }
        if (accepted.length) {
          signal.throwIfAborted();
          await Promise.all(accepted.map((change) => store.remove(change)));
          if (!signal.aborted) setQueue((q) => q.filter((item) => !accepted.some((c) => c.op === item.op)));
        }
      } catch (error) {
        if (signal.aborted) return;
        verified.current = null;
        const code = error instanceof Error ? error.message : "failed";
        if (code === "revoked" || code === "login") {
          loaded.current = true;
          setData(null);
          setRecent(null);
          setIssue(code);
          if (code === "login") await store.cache(null, signal).catch(() => {});
        } else {
          setIssue("failed");
          timer = window.setTimeout(refresh, 12000);
        }
      }
    }
    void sync();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [writable, tick, queue, store, request, home, refresh]);
  async function mark(event: DriveEvent, person: Participant, mark: Mark) {
    if (!data?.take) return;
    const change: Pending = {
      action: "mark",
      op: crypto.randomUUID(),
      actor: data.actor,
      id: event.id,
      revision: event.revision,
      version: person.version,
      member: person.member,
      mark,
    };
    try {
      const previous = await store.add(change);
      setQueue((q) => [...q.filter((item) => item.op !== previous), change]);
    } catch {
      if (!writable || !(await save(change))) setIssue("storage");
    }
  }
  async function save(body: { action: string; [key: string]: unknown }) {
    if (!writable || busy) return false;
    setBusy(true);
    setUnconfirmed(false);
    try {
      await request(body);
      if (body.action === "create") setCreated(body.series + "-0");
      setIssue(undefined);
      refresh();
      return true;
    } catch (error) {
      const code = error instanceof Error ? error.message : "failed";
      if (code === "login" || code === "revoked") {
        refresh();
      } else if (code === "conflict") {
        setIssue("conflict");
        if (body.action === "edit") refresh();
      } else if (body.action === "create" || body.action === "edit") {
        // A successful background read is not a write receipt.
        setUnconfirmed(true);
      } else setIssue("failed");
      return false;
    } finally {
      setBusy(false);
    }
  }
  const display = useMemo(() => {
    // A rejoined member can have a different roster and rights on the same account.
    if (recent?.event?.actor && recent.event.actor !== data?.actor) return null;
    return data && displaySchedule(data, recent?.event);
  }, [data, recent]);
  return {
    data: display,
    snapshot: data,
    recent: display ? null : recent,
    queue,
    issue,
    unconfirmed,
    setUnconfirmed,
    created,
    refresh,
    mark,
    save,
    busy,
    conflicts,
    forget: (item: Pending) => forget(item).catch(() => setIssue("storage")),
  };
}
