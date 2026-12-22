import { useMessages } from "../../i18n";
import { Download, Ellipsis, EllipsisVertical, Share, SquarePlus, Compass, Check } from "lucide-react";
import { desktopInstallGuide, type InstallGuide } from "./install-context";

// Real control symbols with short labels, rather than screenshots tied to one OS release.
export function InstallSteps({ guide }: { guide: InstallGuide }) {
  const t = useMessages("system");
  const external = guide.endsWith("external");
  const ios = guide === "safari" || guide.startsWith("ios");
  const desktop = desktopInstallGuide(navigator.userAgent);
  if (guide === "desktop" && desktop === "other") return <>
    <p>{t("installFaq.missing")}</p>
    <p>{t("installFaq.other")}</p>
  </>;
  const steps = external ? [
    { icon: Ellipsis, title: t("installSteps.openAppMenu"), detail: null },
    { icon: Compass, title: ios ? t("installSteps.useSafari") : t("installSteps.useBrowser"), detail: null },
  ] : ios ? [
    { icon: Share, title: t("installSteps.share"), detail: t("installSteps.shareHelp") },
    { icon: SquarePlus, title: t("installSteps.homeScreen"), detail: t("installSteps.homeScreenHelp") },
    { icon: Check, title: t("installSteps.confirm"), detail: t("installSteps.confirmHelp") },
  ] : guide === "android" ? [
    { icon: EllipsisVertical, title: t("installSteps.browserMenu"), detail: t("installSteps.browserMenuHelp") },
    { icon: Download, title: t("installSteps.installAndroid"), detail: t("installSteps.installAndroidHelp") },
  ] : desktop === "safari" ? [
    { icon: SquarePlus, title: t("installSteps.safariDock"), detail: null },
  ] : [
    { icon: Download, title: t("installSteps.installDesktop"), detail: t("installSteps.installDesktopHelp") },
  ];
  return <ol className="install-steps">{steps.map(({ icon: Icon, title, detail }, index) => <li key={title}><span aria-hidden="true"><Icon size={23} /></span><div><strong>{steps.length > 1 && `${index + 1}. `}{title}</strong>{detail && <p>{detail}</p>}</div></li>)}</ol>;
}
