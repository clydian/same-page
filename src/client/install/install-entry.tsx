import { useMessages } from "../../i18n";
import { Button } from "react-aria-components";
import { Download } from "lucide-react";
import { detectInstallGuide, useInstall } from "./install-context";

export function InstallButton({ className, native = false }: { className?: string; native?: boolean }) {
  const t = useMessages("system");
  const install = useInstall();
  if (!install || install.hidden) return null;
  const guide = detectInstallGuide(navigator.userAgent, navigator.maxTouchPoints);
  const label = guide === "android" ? t("installEntry.install")
    : guide === "desktop" ? t("installEntry.add") : t("installSteps.homeScreen");
  return <Button className={`install-button ${className ?? (install.nativeAvailable ? "primary-button" : "secondary-button")}`} onPress={native && install.promptInstall ? install.promptInstall : install.open}><Download size={18} aria-hidden="true" />{label}</Button>;
}
