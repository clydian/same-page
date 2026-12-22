import { createContext, useContext } from "react";

export const InstallContext = createContext<{
  hidden: boolean;
  runningInApp: boolean;
  legacyAppLaunch: boolean;
  launchMode: import("../diagnostics/startup").StartupFacts["mode"];
  requested: boolean;
  nativeAvailable: boolean;
  suggest: boolean;
  promptInstall: (() => void) | null;
  dismissSuggestion: () => void;
  open: () => void;
} | null>(null);

export const useInstall = () => useContext(InstallContext);

export type InstallGuide = "safari" | "ios-chrome" | "ios-external" | "android" | "android-external" | "desktop";

export function isWeChat(userAgent: string) { return /MicroMessenger/i.test(userAgent); }

export function detectInstallGuide(userAgent: string, touchPoints: number): InstallGuide {
  const ios = /iPad|iPhone|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1);
  const embedded = /MicroMessenger|FBAN|FBAV|Instagram|; wv\)|\bQQ\/|DingTalk|Weibo/i.test(userAgent);
  if (ios) return embedded ? "ios-external" : /CriOS/.test(userAgent) ? "ios-chrome" : "safari";
  if (/Android/.test(userAgent)) return embedded ? "android-external" : "android";
  return "desktop";
}

export function desktopInstallGuide(userAgent: string) {
  if (/Macintosh.*Version\/.*Safari\//.test(userAgent) && !/Chrome\//.test(userAgent)) return "safari";
  if (/\b(?:HeadlessChrome|Chrome|Edg)(?:\/|$)/.test(userAgent)) return "chromium";
  return "other";
}
