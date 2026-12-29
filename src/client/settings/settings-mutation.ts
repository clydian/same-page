import { useMessages, getCurrentLocale, getMessages } from "../../i18n";
import { useEffect, useRef, useState } from "react";
import { lifecycleError } from "../auth/lifecycle-error";
import { confirmedDriveDenial, SettingsRequestError } from "./settings-request";
import { settingsError } from "./settings-error";
import { captureSettingsLifetime, invalidateSettingsLifetime, useSettingsLifetime } from "./use-settings-lifetime";

type MutationResult =
  | { kind: "saved" }
  | { kind: "saved-refresh-failed"; error: unknown }
  | { kind: "failed" | "unconfirmed" | "revoked"; error: unknown; message?: string };

type Current = () => boolean;
type Submission = {
  // Runs only after a confirmed write, before refreshing. Async domain work
  // checks isCurrent again after its own awaits before publishing effects.
  confirmed?: (response: Response, isCurrent: Current) => void | Promise<void>;
  // A read-only check may confirm the original write, confirm it is absent,
  // or throw when the result still cannot be established.
  recoverUnconfirmed?: (isCurrent: Current) => Promise<boolean>;
  refresh?: boolean;
  successMessage?: string;
  requireDriveDenialCode?: boolean;
  rejectionMessage?: (status: number, body: unknown) => string;
};

function mutationMessage(result: MutationResult) {
  const t = getMessages(getCurrentLocale(), "library");
  switch (result.kind) {
    case "saved": return null;
    case "saved-refresh-failed": return t("settingsMutationSavedButRefreshFailed", { value1: String(result.error instanceof SettingsRequestError && [401, 403].includes(result.error.status) ? settingsError(result.error, "") : "") });
    case "failed": return result.message ?? (result.error instanceof SettingsRequestError && result.error.code ? lifecycleError(result.error.code) : t("settingsMutationFailedSaveChangesBeen"));
    case "unconfirmed": return t("settingsMutationOperationResultNotConfirmed");
    case "revoked": return result.message ?? settingsError(result.error, t("settingsMutationOperationPermissionHasBeen"));
  }
}

// Mount this hook inside the user/drive-keyed view. The same synchronous gate
// protects submissions and recovery reads, even before React renders pending.
export function useSettingsMutation({ enabled = true, paused = false, refresh: read, onRevoked, initialRecovery }: {
  enabled?: boolean;
  // Pause identity/network work without treating a normal authority reread as
  // an interrupted submission. Reads can recover disabled mutation authority.
  paused?: boolean;
  initialRecovery?: "saved" | "unconfirmed";
  refresh: (isCurrent: Current) => Promise<void>;
  onRevoked?: () => void;
}) {
  const t = useMessages("library");
  const lifetime = useSettingsLifetime(paused);
  const gate = useRef({ pending: false, needsRefresh: Boolean(initialRecovery), confirmed: initialRecovery === "saved" });
  const transport = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(Boolean(initialRecovery));
  const [message, setMessage] = useState<string | null>(() => initialRecovery
    ? mutationMessage({ kind: initialRecovery === "saved" ? "saved-refresh-failed" : "unconfirmed", error: null })
    : null);
  const requireRefresh = (value: boolean) => {
    gate.current.needsRefresh = value;
    setNeedsRefresh(value);
  };
  const finish = () => { transport.current = null; gate.current.pending = false; setPending(false); };

  // Stopping a client wait cannot roll back a submitted write. Only offer this
  // where a revision or a stable request id protects the next explicit attempt.
  const stopWaiting = () => {
    if (!gate.current.pending) return;
    invalidateSettingsLifetime(lifetime);
    transport.current?.abort();
    requireRefresh(true);
    finish();
    setMessage(gate.current.confirmed ? t("useUnsavedChangesSaveHasBeenConfirmed") : t("settingsMutationOperationResultNotConfirmed"));
  };
  useEffect(() => {
    if (paused && gate.current.pending) {
      gate.current.pending = false; setPending(false); requireRefresh(true);
      setMessage(t("settingsMutationOperationResultNotConfirmed"));
    }
  }, [paused, t]);

  // Only a successful read acknowledges uncertainty; a failed read keeps the
  // original write diagnosis so a confirmed save never looks like a failed save.
  const refresh = async () => {
    if (paused || gate.current.pending) return false;
    const isCurrent = captureSettingsLifetime(lifetime);
    gate.current.pending = true; setPending(true);
    try {
      await read(isCurrent);
      if (isCurrent()) { requireRefresh(false); setMessage(null); return true; }
      return false;
    } catch (error) {
      if (isCurrent()) {
        requireRefresh(true);
        if (error instanceof SettingsRequestError && [401, 403].includes(error.status)) onRevoked?.();
        setMessage(previous => previous ?? settingsError(error, t("settingsMutationTemporarilyUnableReRead")));
      }
      throw error;
    } finally { if (isCurrent()) finish(); }
  };

  // true: write and follow-up confirmed; false: current failure; null: no
  // submission or an obsolete completion. Callers never classify HTTP outcomes.
  const submit = async (request: (signal: AbortSignal) => Promise<Response>, submission: Submission = {}): Promise<boolean | null> => {
    if (!enabled || paused || gate.current.pending || gate.current.needsRefresh) return null;
    const isCurrent = captureSettingsLifetime(lifetime);
    const controller = transport.current = new AbortController();
    gate.current.confirmed = false;
    gate.current.pending = true; setPending(true); setMessage(null);
    try {
      let response: Response;
      try { response = await request(controller.signal); }
      catch (error) { return await recover(error); }
      if (!isCurrent()) return null;
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        const error = new SettingsRequestError(response.status, typeof body?.error === "string" ? body.error : undefined);
        if (submission.requireDriveDenialCode && [401, 403].includes(response.status) && !confirmedDriveDenial(response.status, error.code)) {
          return await recover(error);
        }
        if (response.status >= 500) return await recover(error);
        return publish({ kind: response.status === 401 || response.status === 403 ? "revoked" : "failed",
          error, message: submission.rejectionMessage?.(response.status, body) });
      }
      try {
        await submission.confirmed?.(response, isCurrent);
      } catch (error) {
        return submission.recoverUnconfirmed
          ? await recover(error)
          : publish({ kind: "saved-refresh-failed", error });
      }
      return await complete();
    } finally { if (isCurrent()) finish(); }

    async function complete() {
      if (!isCurrent()) return null;
      try {
        gate.current.confirmed = true;
        if (submission.refresh !== false) await read(isCurrent);
        return publish({ kind: "saved" });
      } catch (error) {
        return publish({ kind: "saved-refresh-failed", error });
      }
    }

    async function recover(error: unknown) {
      if (!isCurrent()) return null;
      if (!submission.recoverUnconfirmed) return publish({ kind: "unconfirmed", error });
      let saved: boolean;
      try { saved = await submission.recoverUnconfirmed(isCurrent); }
      catch { return publish({ kind: "unconfirmed", error }); }
      if (!isCurrent()) return null;
      return saved ? await complete() : publish({ kind: "failed", error });
    }

    function publish(outcome: MutationResult) {
      if (!isCurrent()) return null;
      const revoked = outcome.kind === "revoked" || (outcome.kind === "saved-refresh-failed" && outcome.error instanceof SettingsRequestError && [401, 403].includes(outcome.error.status));
      if (revoked) onRevoked?.();
      requireRefresh(outcome.kind === "unconfirmed" || outcome.kind === "revoked" || outcome.kind === "saved-refresh-failed" ||
        (outcome.kind === "failed" && outcome.error instanceof SettingsRequestError && [404, 409].includes(outcome.error.status)));
      setMessage(outcome.kind === "saved" ? submission.successMessage ?? null : mutationMessage(outcome));
      return outcome.kind === "saved";
    }
  };

  return { pending, needsRefresh, message, blocked: !enabled || paused || pending || needsRefresh, submit, refresh, stopWaiting };
}
