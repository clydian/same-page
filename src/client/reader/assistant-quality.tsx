import { useMessages } from "../../i18n";
import { useQuality } from "./use-quality";
import "./assistant-quality.css";

export function QualitySettings({ quality }: { quality: ReturnType<typeof useQuality> }) {
  const t = useMessages("reader");
  const { generation, busy, message, change } = quality;
  if (generation === undefined && !message) return null;
  return (
    <section className="sa-quality">
      <strong>{t("quality.title")}</strong>
      {generation !== undefined && (
        <>
          <p>{t("quality.notice")}</p>
          <div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void change(generation ? "disable" : "enable")}
            >
              {generation ? t("quality.disable") : t("quality.enable")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (window.confirm(t("quality.confirm"))) void change("delete");
              }}
            >
              {t("quality.delete")}
            </button>
          </div>
        </>
      )}
      {message && <small role="status">{t(`quality.${message}`)}</small>}
    </section>
  );
}
export function AccountQuality({ user }: { user: string }) {
  const quality = useQuality(user);
  return <QualitySettings quality={quality} />;
}
