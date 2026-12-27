import type { ReactNode } from "react";
import "./loading-status.css";

// Keep the status accessible immediately; only defer its visual appearance.
// The containing region owns its space, so a fast response cannot move controls.
export function PendingText({ children }: { children: ReactNode }) {
  return <span className="pending-text">{children}</span>;
}

export function LoadingStatus({ children, page, className = "" }: { children: ReactNode; page?: boolean; className?: string }) {
  return <p className={page ? "page-loading" : `loading-status ${className}`} role="status">{children}</p>;
}
