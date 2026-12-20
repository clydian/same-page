import { buildVersion } from "../../shared/build";
import { z } from "zod";
import { submission, isIncident, type Span, type Outcome } from "../../shared/quality";

const key = "quality-opt-in-v1";
const ttl = 600000;
type Batch = {
  zero: number;
  files: Map<string, number>;
  random: boolean;
  pending: Set<Span>;
  spans: Span[];
  timer: number;
};
let active: Batch | undefined;
let launch: ((result: Outcome<"launch">) => void) | undefined;
let sending: AbortController | undefined;
let nextSend = 0;
let wake = 0;
let recoveries = 0;
let stopped = false;
const queueKey = "quality-pending-v1";
const items = z.array(z.strictObject({
  payload: submission, expires: z.int(), attempts: z.int().min(0).max(3),
})).max(3);
type Queue = z.infer<typeof items>;
function write(queue: Queue) {
  if (queue.length) localStorage.setItem(queueKey, JSON.stringify(queue));
  else localStorage.removeItem(queueKey);
}
function read(): Queue {
  const raw = localStorage.getItem(queueKey);
  if (!raw) return [];
  let decoded: unknown;
  try { if (raw.length <= 8192) decoded = JSON.parse(raw); }
  catch { /* Discard a damaged queue. */ }
  const parsed = items.safeParse(decoded);
  const now = Date.now();
  const queue = parsed.success ? parsed.data.filter(item =>
    item.expires > now && item.expires <= now + ttl && item.attempts < 3) : [];
  if (!parsed.success || parsed.data.length !== queue.length) write(queue);
  return queue;
}

export function qualityConsent(): boolean | null {
  try { return localStorage.getItem(key) === "yes"; }
  catch { return null; }
}
function clear() {
  stopped = true;
  if (active) window.clearTimeout(active.timer);
  active = launch = undefined;
  if (!qualityConsent()) { try { write([]); } catch { /* Storage denied. */ } }
  window.clearTimeout(wake);
  sending?.abort();
}
export function setQualityConsent(value: boolean) {
  clear();
  try {
    if (value) localStorage.setItem(key, "yes");
    else { localStorage.removeItem(key); write([]); }
    stopped = !value;
    return qualityConsent();
  } catch { return null; }
}
function enabled() {
  return import.meta.env.VITE_QUALITY_ENABLED === "true" && !stopped && qualityConsent() === true;
}

// An offline hint can be stale. Spend only the first attempt in a visible
// window, keeping two attempts for reconnect and a lost acknowledgement.
function nextItem(queue: Queue) {
  if (navigator.onLine) return queue[0];
  if (document.visibilityState === "visible") return queue.find(item => item.attempts === 0);
}

function scheduleSend() {
  window.clearTimeout(wake);
  if (sending || !enabled()) return;
  try {
    const queue = read();
    if (!queue.length) return;
    const expires = Math.min(...queue.map(item => item.expires));
    wake = window.setTimeout(() => void send(), Math.max(0, (nextItem(queue) ? Math.min(nextSend, expires) : expires) - Date.now()));
  } catch { clear(); }
}
async function send() {
  if (!enabled()) return clear();
  if (nextSend > Date.now() || sending) return scheduleSend();
  try {
    const queue = read();
    const item = nextItem(queue);
    if (!item) return;
    nextSend = Date.now() + 15000;
    item.attempts++;
    write(queue);
    sending = new AbortController();
    const response = await fetch("/api/quality", {
      method: "POST", credentials: "omit", referrerPolicy: "no-referrer", redirect: "error",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(item.payload),
      signal: AbortSignal.any([sending.signal, AbortSignal.timeout(5000)]),
    });
    if (response.status < 500 && enabled()) write(read().filter(entry => entry.payload.id !== item.payload.id));
  } catch { /* Offline or lost acknowledgement. Retry with the same batch id. */ }
  finally {
    sending = undefined;
    scheduleSend();
  }
}

function close(batch: Batch) {
  if (active !== batch) return;
  active = undefined;
  window.clearTimeout(batch.timer);
  batch.files.clear();
  for (const span of batch.pending) span.duration = Math.max(0, Math.min(3000, Math.round((performance.now()-batch.zero)/100)-span.start));
  if (!enabled() || !batch.spans.length ||
    (!batch.random && !batch.spans.some(isIncident))) return;
  try {
    const mode = ["standalone","minimal-ui","window-controls-overlay","fullscreen"].some(
      mode => window.matchMedia?.(`(display-mode: ${mode})`).matches)
      || ("standalone" in navigator && navigator.standalone === true) ? "app" : "browser";
    const queue = read();
    if (queue.length >= 3 || (!batch.random && queue.some(item => item.payload.lane === "focus"))) return;
    const payload = submission.parse({ version: 1, id: crypto.randomUUID(), build: buildVersion, mode,
      lane: batch.random ? "random" : "focus", spans: batch.spans.sort((a,b) => a.start-b.start) });
    queue.push({ payload, attempts: 0, expires: Date.now() + ttl });
    write(queue);
    scheduleSend();
  } catch { /* No secure randomness: discard. */ }
}

// The cohort is fixed before outcomes. One span represents one real operation,
// including overlapping tasks. Local score keys never enter the serialized data.
export function observe<K extends Span["operation"]>(operation: K, scoreId?: string): (result: Outcome<K>) => void {
  if (!enabled()) return () => {};
  const start = performance.now();
  const online = navigator.onLine, generation = recoveries;
  const batch: Batch = active ??= { zero: start, files: new Map(), random: Math.random() < 0.05,
    pending: new Set(), spans: [], timer: 0 };
  if (batch.spans.length >= 12 || start - batch.zero >= 300000) return () => {};
  const file = scoreId ? batch.files.get(scoreId) ?? batch.files.size + 1 : 0;
  if (scoreId) batch.files.set(scoreId, file);
  const span: Span = { operation, file, start: Math.round((start - batch.zero)/100),
    duration: 0, network: online ? "online" : "offline", result: "incomplete" };
  batch.pending.add(span);
  batch.spans.push(span);
  const arm = () => {
    window.clearTimeout(batch.timer);
    batch.timer = window.setTimeout(() => close(batch), Math.min(batch.pending.size ? 300000 : 4000, batch.zero + 300000 - performance.now()));
  };
  arm();
  let done = false;
  return result => {
    if (done || batch !== active || !enabled()) return;
    done = true;
    batch.pending.delete(span);
    span.result = result;
    span.duration = Math.min(3000, Math.round((performance.now()-start)/100));
    span.network = navigator.onLine ? (!online || generation !== recoveries ? "recovered" : "online") : online ? "lost" : "offline";
    arm();
  };
}

export function initQuality(startup: boolean) {
  if (import.meta.env.VITE_QUALITY_ENABLED !== "true") {
    try { if (localStorage.getItem(queueKey)) write([]); } catch { /* Storage denied. */ }
    return;
  }
  window.addEventListener("storage", event => {
    if (event.key === key || event.key === null) {
      clear();
      stopped = !qualityConsent();
    }
  });
  window.addEventListener("online", () => { if (enabled()) { recoveries++; scheduleSend(); } });
  window.addEventListener("pagehide", () => { if (active) close(active); });
  window.addEventListener("pageshow", scheduleSend);
  document.addEventListener("visibilitychange", scheduleSend);
  if (!enabled()) return clear();
  scheduleSend();
  if (startup && enabled()) launch = observe("launch");
}
export function finishLaunch(result: Outcome<"launch">) {
  launch?.(result);
  launch = undefined;
}
