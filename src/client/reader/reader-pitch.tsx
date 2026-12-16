import { Mic, Square } from "lucide-react";
import { useEffect, useEffectEvent } from "react";
import { useMessages } from "../../i18n";
import { useAppearance } from "../appearance/appearance-context";
import { PitchMonitorNote, PitchMonitorPlot } from "../pitch-monitor/pitch-monitor-plot";
import { monitorSeconds, usePitchMonitor } from "../pitch-monitor/use-pitch-monitor";
import "../pitch-monitor/pitch-monitor.css";

const semitones = 10;

export default function ReaderPitch() {
  const t = useMessages("practice");
  const { dark } = useAppearance();
  const { status, start, stopListening, resumeListening, view, error } = usePitchMonitor(semitones);
  const stop = useEffectEvent(() => stopListening());

  useEffect(() => {
    const hide = () => { if (document.hidden) stop(); };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", stop);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", stop);
    };
  }, []);

  const active = status !== "idle" && !resumeListening;
  const Icon = active ? Square : Mic;
  return <div className="reader-pitch">
    <PitchMonitorPlot frames={active ? view.frames : []} right={view.current.time} center={view.center}
      seconds={monitorSeconds} semitones={semitones} signature={0} tonic={0}
      label={t("pitchMonitor.graph")} showPitchLine dark={dark} />
    <div className="reader-tool-row">
      {active && view.current.midi !== null ? <PitchMonitorNote midi={view.current.midi} /> : <strong>—</strong>}
      <button type="button" className="primary-button" onClick={resumeListening ?? (active ? stopListening : () => void start())}>
        <Icon size={18} />{t(active ? "sight.stop" : "pitchMonitor.listen")}
      </button>
    </div>
    {status === "starting" && !resumeListening && <p role="status">{t("sight.waitingMicrophone")}</p>}
    {error && <p role="alert">{t(`sight.${error}`)}</p>}
  </div>;
}
