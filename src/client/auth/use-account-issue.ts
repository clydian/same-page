import { useEffect, useState } from "react";
import type { OnlineIdentityState } from "./application-identity";

// Presentation only. Keep recovery controls in place during the next check.
// On Mine, give the first automatic retry a chance before showing a sync issue.
export function useAccountIssue(state: OnlineIdentityState, delay = 0) {
  const [previous, setPrevious] = useState<"unreachable" | "local-unavailable" | null>(null);
  const issue = state === "checking" ? previous
    : state === "unreachable" || state === "local-unavailable" ? state : null;
  if (issue !== previous) setPrevious(issue);

  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!delay || issue !== "unreachable") return;
    const timer = setTimeout(() => setVisible(true), delay);
    return () => clearTimeout(timer);
  }, [issue, delay]);
  if (visible && issue !== "unreachable") setVisible(false);
  return delay && issue === "unreachable" && !visible ? null : issue;
}
