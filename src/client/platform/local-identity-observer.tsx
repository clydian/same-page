import { useSessionRecovery } from "../auth/session-recovery";
import { connections, connectionsEnabled } from "../connection/connection";
import { observeNavigationSession } from "../settings/navigation-events";
import { ReadingPreferenceRecovery } from "../reader/reading-preference-recovery";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { OutboxRecoveryCoordinator } from "../annotations/outbox-recovery-coordinator";
import { useApplicationIdentity } from "../auth/application-identity";
import {
  activateAuthenticatedLocalOwner,
  type LocalWorkspaceOwnerKey,
} from "./local-workspace";
import { notifyReaderIdentityChange } from "../reader/reader-cache-events";
import { clearDiagnostics } from "../diagnostics/diagnostics";
import { observeMarkdownDraftLogout } from "../score-library/attachments/markdown-drafts";

export function LocalIdentityObserver() {
  useEffect(observeMarkdownDraftLogout, []);
  const identity = useApplicationIdentity();
  const userId = identity.authenticatedUserId ?? undefined;
  useLayoutEffect(() => {
    if (connectionsEnabled && identity.authenticatedSessionId) connections.acceptIdentity(identity.authenticatedSessionId);
  }, [identity.authenticatedSessionId]);
  useSessionRecovery(identity.onlineState, identity.session.isRefetching, identity.session.error?.status);
  useLayoutEffect(() => {
    observeNavigationSession(identity.authenticatedUserId ? `${identity.authenticatedUserId}:${identity.authenticatedSessionId ?? ""}` : null, identity.localUserId, identity.onlineState === "checking" || identity.onlineState === "unreachable" || identity.onlineState === "local-unavailable");
  }, [identity.authenticatedUserId, identity.authenticatedSessionId, identity.localUserId, identity.onlineState]);
  useEffect(() => {
    if (!userId) return;
    const controller = new AbortController();
    void import('../sight-singing/pending-results').then(({ startResultRecovery }) => {
      if (!controller.signal.aborted) startResultRecovery(userId, controller.signal);
    }).catch(() => { /* An offline launch can recover on the next authenticated start. */ });
    return () => controller.abort();
  }, [userId, identity.authenticatedSessionId]);
  const readerIdentity = useRef(identity.localUserId);
  const [identityState, setIdentityState] = useState<{
    observedUserId: string | undefined;
    activation: number;
    recoveryOwner: LocalWorkspaceOwnerKey | null;
  }>({ observedUserId: userId, activation: 0, recoveryOwner: null });

  useEffect(() => {
    const controller = new AbortController();
    if (!userId) return;
    const activation = identityState.activation;
    void activateAuthenticatedLocalOwner(userId, controller.signal).then((ownerKey) => {
      if (controller.signal.aborted) return;
      setIdentityState((current) =>
        current.observedUserId === userId &&
        current.activation === activation
          ? { ...current, recoveryOwner: ownerKey }
          : current,
      );
    }).catch(() => { /* Local storage failure must not turn a valid online session into a logout. */ });
    return () => controller.abort();
  }, [identityState.activation, userId]);

  useLayoutEffect(() => {
    if (readerIdentity.current === identity.localUserId) return;
    readerIdentity.current = identity.localUserId;
    clearDiagnostics();
    notifyReaderIdentityChange();
  }, [identity.localUserId]);

  if (identityState.observedUserId !== userId) {
    setIdentityState({
      observedUserId: userId,
      activation: identityState.activation + 1,
      recoveryOwner: null,
    });
    return null;
  }

  return userId && identityState.recoveryOwner ? (
    <><ReadingPreferenceRecovery key={`preferences:${identityState.activation}`} ownerKey={identityState.recoveryOwner} /><OutboxRecoveryCoordinator
      key={identityState.activation}
      ownerKey={identityState.recoveryOwner}
    /></>
  ) : null;
}
