import { getMessages, getCurrentLocale } from "../../i18n";
import { useSyncExternalStore } from "react";
import { buildId } from "../../shared/build";
import { releaseTargetSchema, type ReleaseTarget, type ReleaseChannel } from "../../shared/release-channels";
import { type ReleaseReceipt, readReleaseReceipt, writeReleaseReceipt, releaseSelectionLock, sameReleaseTarget } from "../../shared/release-receipt";
import { holdUpdate } from "./update-safety";
const systemText = (key: string) => getMessages(getCurrentLocale(), "system")(key);

// An opaque wake-up for other tabs. Only a same-origin GET can tell them
// which channel the browser selected. Older tabs already listen for storage.
export const releaseChangeKey = "same-page-release-change";

let state: { target: ReleaseTarget | null; runningChannel: ReleaseChannel | null; busy: boolean; error: string } = { target: null, runningChannel: null, busy: false, error: "" };
const listeners = new Set<() => void>();
function update(patch: Partial<typeof state>) { state = { ...state, ...patch }; listeners.forEach(fn => fn()); }
export function useReleaseChannel() { return useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => state); }
async function startReadback() {
  // Start the independent online read while this document can still fetch.
  // CacheStorage may settle after navigation starts. Capture rejection now,
  // then preserve offline attribution and propagate the readback error below.
  const readback = fetch("/api/client-release", { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(8000) })
    .then(response => ({ response }), (error: unknown) => ({ error }));
  const receipt = await readReleaseReceipt(location.origin);
  // The permitted running build can be identified offline; selection authority stays online.
  update({ runningChannel: receipt.permitted?.target === buildId ? receipt.permitted.channel : null });
  return { receipt, readback };
}

async function reconcileSelection(passive = false): Promise<ReleaseTarget> {
  // A passive GET must not make another window queue behind its network timeout.
  // Explicit selection already holds the lock across POST and confirmation.
  const locks = passive && navigator.locks;
  const { receipt, readback } = await (locks ? locks.request(releaseSelectionLock, startReadback) : startReadback());
  const result = await readback;
  if ("error" in result) throw result.error;
  const response = result.response;
  if (!response.ok) throw new Error(systemText("releaseChannel.unavailable"));
  const target = releaseTargetSchema.parse(await response.json());
  if (!locks) return commitReadback(receipt, target);
  return locks.request(releaseSelectionLock, async () => {
    const current = await readReleaseReceipt(location.origin);
    // A concurrent selection or activation supersedes this in-flight GET.
    // Reconcile under the lock instead of writing an old response over it.
    if (current.pending?.intent !== receipt.pending?.intent || !sameReleaseTarget(current.confirmed, receipt.confirmed)
      || !sameReleaseTarget(current.permitted, receipt.permitted)) return reconcileSelection();
    return commitReadback(current, target);
  });
}

async function commitReadback(receipt: ReleaseReceipt, target: ReleaseTarget) {
  // Identical running bytes already have display permission. A confirmed change
  // of channel only updates that permission's attribution, not the running shell.
  const permitted = receipt.permitted?.target === buildId && target.target === buildId ? target : receipt.permitted;
  // Handles a crash before POST, lost POST response and crash before confirmation.
  // Never restores a beta Cookie from local metadata; online readback is authoritative.
  // Chromium replaces an existing Cache Storage entry by deleting it first.
  // A routine readback must leave the committed offline permit intact at shutdown.
  if (receipt.pending || !sameReleaseTarget(receipt.confirmed, target) || !sameReleaseTarget(receipt.permitted, permitted)) {
    await writeReleaseReceipt(location.origin, { confirmed: target, ...(permitted ? { permitted } : {}) });
  }
  update({ target, runningChannel: permitted?.target === buildId ? permitted.channel : target.target === buildId ? target.channel : null, error: "" });
  return target;
}
export async function refreshReleaseChannel() {
  try {
    return await reconcileSelection(true);
  } catch (error) {
    update({ error: navigator.onLine === false ? "" : systemText("releaseChannel.readFailed") });
    throw error;
  }
}
export async function selectReleaseChannel(channel: ReleaseChannel) {
  if (!navigator.onLine) { update({ error: systemText("releaseChannel.switchOffline") }); return; }
  if (!navigator.locks) { update({ error: systemText("releaseChannel.locksUnavailable") }); return; }
  update({ busy: true, error: "" });
  const release = holdUpdate();
  try {
    await navigator.locks.request(releaseSelectionLock, async () => {
      const intent = crypto.randomUUID(), receipt = await readReleaseReceipt(location.origin);
      await writeReleaseReceipt(location.origin, { ...receipt, pending: { channel, intent } });
      const response = await fetch("/api/client-release", { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ channel, intent }), signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error(systemText("releaseChannel.saveFailed"));
      // Notify even if our own confirmation fails after the Cookie changed.
      try { localStorage.setItem(releaseChangeKey, crypto.randomUUID()); }
      catch { /* Focus, reconnect and opening the picker still read back. */ }
      const target = await reconcileSelection();
      if (target.channel !== channel || target.intent !== intent) throw new Error(systemText("releaseChannel.selectionUnconfirmed"));
      window.dispatchEvent(new Event("same-page-check-update"));
    });
  } catch (error) { update({ error: error instanceof Error && !(error instanceof TypeError) ? error.message : systemText("releaseChannel.switchFailed") }); }
  finally { release(); update({ busy: false }); }
}
export function releaseChannelDiagnostics() { return state.target ? { channel: state.target.channel, target: state.target.target, backend: state.target.backend } : null; }
