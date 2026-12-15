import type { ReactNode } from "react";
import { useLocation } from "react-router-dom";

// The shell reserves all four safe areas once, including while route content loads or fails.
export function OrdinaryPage({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const practiceRoute = /^\/choirs\/[^/]+\/(sight-singing|rhythm)\/?$/i.test(pathname);
  return <div className="page-with-footer" data-practice-route={practiceRoute || undefined}>{children}</div>;
}
