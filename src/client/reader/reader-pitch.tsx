import { MicrophoneNotice } from "../playback/microphone-notice";
import { Mic, MicOff } from "lucide-react";
import { useEffect, useEffectEvent } from "react";
import { useMessages } from "../../i18n";
import { useAppearance } from "../appearance/appearance-context";
import { PitchMonitorNote, PitchMonitorPlot } from "../pitch-monitor/pitch-monitor-plot";
import { monitorSeconds, usePitchMonitor } from "../pitch-monitor/use-pitch-monitor";
import "../pitch-monitor/pitch-monitor.css";

const semitones = 10;

export default function ReaderPitch({ minimized }: { minimized: boolean }) {
  const t = useMessages("practice");
  const reader = useMessages("reader");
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

  const needsGesture = status === "idle" || Boolean(resumeListening);
  const midi = status === "live" ? view.current.midi : null;
  return <div className="reader-pitch">
    {!minimized && <PitchMonitorPlot frames={status === "live" ? view.frames : []} right={view.current.time} center={view.center}
      seconds={monitorSeconds} semitones={semitones} signature={0} tonic={0}
      label={t("pitchMonitor.graph")} showPitchLine dark={dark} />}
    {error && <MicrophoneNotice error={error} minimized={minimized} />}
    <div className="reader-tool-row">
      {needsGesture && minimized && <MicOff size={18} role="img" aria-label={reader("expandToListen")} />}
      {needsGesture && !minimized && <button type="button" className="primary-button" onClick={resumeListening ?? (() => void start())}>
        <Mic size={18} />{t(error === "inputStalled" ? "pitchMonitor.restart" : error ? "retry" : "pitchMonitor.listen")}
      </button>}
      {!needsGesture && (midi === null ? <strong>—</strong> : <PitchMonitorNote midi={midi} />)}
    </div>
    {status === "starting" && !resumeListening && <p className={minimized ? "visually-hidden" : undefined}
      role="status">{t("pitchMonitor.connecting")}</p>}
  </div>;
}
