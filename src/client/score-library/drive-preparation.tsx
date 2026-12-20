import { useMessages } from "../../i18n";
import { Link } from "react-router-dom";
import { loginHref } from "../auth/login-return";
import { DriveSuggestion } from "../components/drive-suggestion";

export function DrivePreparation({ choirId }: { choirId: string }) {
  const t = useMessages("library");
  const entry = useMessages("entry");
  return <DriveSuggestion id="preparation" label={t("drivePreparationRehearsalPreparation")} title={t("drivePreparationJoinDrive")}
    closeLabel={t("drivePreparationNotUsedTimeBeing")}
    action={<Link className="primary-button" to={loginHref(`/choirs/${choirId}`)}>{entry("authIdentify")}</Link>}>
    <p>{t("drivePreparationJoinHint", { myDrives: entry("home.myDrives") })}</p>
  </DriveSuggestion>;
}
