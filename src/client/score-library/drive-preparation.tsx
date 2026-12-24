import { Button } from "react-aria-components";
import { Link } from "react-router-dom";
import { useMessages } from "../../i18n";
import { loginHref } from "../auth/login-return";
import { DriveSuggestion } from "../components/drive-suggestion";
import { useInstall } from "../install/install-context";
import "./drive-preparation.css";

export function DrivePreparation({ joinChoirId }: { joinChoirId?: string }) {
  const t = useMessages("library");
  const entry = useMessages("entry");
  const system = useMessages("system");
  const install = useInstall();
  const offerInstall = install?.suggest;
  if (!offerInstall && !joinChoirId) return null;

  const installTitle = system("installEntry.addApp");
  const installHint = system("installEntry.rehearse");
  const joinTitle = t("drivePreparationJoinDrive");
  const joinHint = t("drivePreparationJoinHint", { myDrives: entry("home.myDrives") });
  const preparation = t("drivePreparationRehearsalPreparation");
  return <DriveSuggestion id="preparation"
    label={joinChoirId ? preparation : system("installEntry.suggestion")}
    title={joinChoirId ? joinTitle : installTitle}
    closeLabel={joinChoirId ? t("drivePreparationNotUsedTimeBeing") : system("installEntry.dismiss")}
    onDismiss={offerInstall ? install.dismissSuggestion : undefined}
    action={<>
      {install?.promptInstall && <Button className="primary-button" onPress={install.promptInstall}>{system("installEntry.install")}</Button>}
      {offerInstall && <Button className="secondary-button" onPress={install.open}>{system("installEntry.how")}</Button>}
      {joinChoirId && <Link className="primary-button" to={loginHref(`/choirs/${joinChoirId}`)}>{entry("authIdentify")}</Link>}
    </>}>
    <p>{joinChoirId ? joinHint : installHint}</p>
  </DriveSuggestion>;
}
