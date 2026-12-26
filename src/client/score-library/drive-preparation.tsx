import { Button } from "react-aria-components";
import { Link } from "react-router-dom";
import { useMessages } from "../../i18n";
import { loginHref } from "../auth/login-return";
import { DriveSuggestion } from "../components/drive-suggestion";
import { useInstall } from "../install/install-context";
import "./drive-preparation.css";

export function DrivePreparation({ joinChoirId, onJoin }: { joinChoirId?: string; onJoin?: () => void }) {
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
  const both = offerInstall && joinChoirId;
  return <DriveSuggestion id="preparation"
    label={joinChoirId ? preparation : system("installEntry.suggestion")}
    title={both ? preparation : joinChoirId ? joinTitle : installTitle}
    closeLabel={joinChoirId ? t("drivePreparationNotUsedTimeBeing") : system("installEntry.dismiss")}
    onDismiss={offerInstall ? install.dismissSuggestion : undefined}
    action={<>
      {install?.promptInstall && <Button className="primary-button" onPress={install.promptInstall}>{system("installEntry.install")}</Button>}
      {offerInstall && <Button className="secondary-button" onPress={install.open}>{system("installEntry.how")}</Button>}
      {onJoin ? <Button className="primary-button" onPress={onJoin}>{joinTitle}</Button> : joinChoirId && <Link className="primary-button" to={loginHref(`/choirs/${joinChoirId}`)}>{entry("authIdentify")}</Link>}
    </>}>
    {both ? <ol className="preparation-steps">
      <li><span className="preparation-step-marker" aria-hidden="true">1</span>
        <div><strong>{installTitle}</strong><p>{installHint}</p></div>
      </li>
      <li><span className="preparation-step-marker" aria-hidden="true">2</span>
        <div><strong>{joinTitle}</strong><p>{joinHint}</p></div>
      </li>
    </ol> : <p>{joinChoirId ? joinHint : installHint}</p>}
  </DriveSuggestion>;
}
