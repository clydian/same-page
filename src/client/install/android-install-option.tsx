import { InstallSteps } from "./install-steps";
import { useAppLocale, useMessages } from "../../i18n";
import { connectionFetch, connectionUrl } from "../connection/connection";
import { useEffect, useState, type ReactNode } from "react";
import { androidReleaseSchema, type AndroidRelease } from "../../shared/android-release";

/** Mounted only in external Android browsers, after the user opens installation. */
export function AndroidInstallOption({ children, page = false }: { children?: ReactNode; page?: boolean }) {
  const t = useMessages("system");
  const { locale } = useAppLocale();
  const [release, setRelease] = useState<AndroidRelease | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void connectionFetch("/api/android-release", { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) return;
        const data: { release?: unknown } = await response.json();
        const parsed = androidReleaseSchema.safeParse(data.release);
        if (!controller.signal.aborted && parsed.success) setRelease(parsed.data);
      }).catch(() => { /* The existing PWA choice remains available offline. */ });
    return () => controller.abort();
  }, []);
  const browser = !release && page && !children ? <InstallSteps guide="android" /> : <>
    {children}
    <details className="install-choice-manual">
      <summary className={children ? undefined : "primary-button"}>{t("installProvider.manual")}</summary>
      <InstallSteps guide="android" />
    </details>
  </>;
  if (!release) return browser;
  const Heading = page ? "h2" : "h3";
  return <div className="install-choices">
    <p className="install-choice-intro">{t("androidInstallOption.choose")}</p>
    <section className="install-choice" aria-label={t("androidInstallOption.installBrowser")}>
      <Heading>{t("androidInstallOption.installBrowser")}</Heading>
      {browser}
    </section>
    <div className="install-choice-or">{t("androidInstallOption.or")}</div>
    <section className="install-choice" aria-label={t("androidInstallOption.apk")}>
      <Heading>{t("androidInstallOption.installApk")}</Heading>
      <a className="secondary-button install-native" href={connectionUrl("/api/android-release/apk")} download>{t("androidInstallOption.download")}</a>
      <p className="install-note">{t("install.apkVersion", { version: release.versionName, size: (release.size / 1024 / 1024).toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}</p>

      <details className="install-fallback"><summary>{t("androidInstallOption.details")}</summary>
        <p>{t("androidInstallOption.permission")}</p>
        <p>{t("androidInstallOption.signIn")}</p>
      </details>
    </section>
  </div>;
}
