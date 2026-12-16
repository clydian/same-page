import { playbackAudioSession } from "@same-page/player/playback-audio-session";
import { Mic, Square } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useMessages } from "../../i18n";
import { openPitchInput } from "../pitch-monitor/pitch-input";
import { formatCents, pitchName } from "../sight-singing/pitch-feedback";

export default function ReaderPitch() {
  const t = useMessages("practice");
  const [session] = useState(() => playbackAudioSession());
  const capture = useRef<AbortController | null>(null);
  const [listening, setListening] = useState(false);
  const [resume, setResume] = useState<() => void>();
  const [error, setError] = useState<"microphoneDenied" | "microphoneUnavailable" | "audioFailure">();
  const [midi, setMidi] = useState<number | null>(null);

  const stop = useCallback(() => {
    capture.current?.abort();
    capture.current = null;
    session.release();
    setListening(false);
    setResume(undefined);
    setMidi(null);
  }, [session]);

  useEffect(() => {
    const hide = () => { if (document.hidden) stop(); };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", stop);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", stop);
      stop();
    };
  }, [stop]);

  async function start() {
    const controller = new AbortController();
    capture.current = controller;
    setError(undefined);
    setListening(true);
    session.request("play-and-record");
    try {
      await openPitchInput(controller.signal, ({ pitch }) => setMidi(pitch.clear.current.midi),
        () => { stop(); setError("audioFailure"); }, next => setResume(() => next));
      if (!controller.signal.aborted) setResume(undefined);
    } catch (reason) {
      if (controller.signal.aborted) return;
      stop();
      const name = reason instanceof DOMException ? reason.name : "";
      setError(name === "NotAllowedError" || name === "SecurityError" ? "microphoneDenied"
        : name === "NotFoundError" || name === "NotSupportedError" ? "microphoneUnavailable" : "audioFailure");
    }
  }

  const active = listening && !resume;
  const Icon = active ? Square : Mic;
  return <>
    <div className="reader-tool-row">
      <strong>{midi === null ? "—" : `${pitchName(Math.round(midi))}  ${formatCents((midi - Math.round(midi)) * 100)} ¢`}</strong>
      <button type="button" className="primary-button" onClick={resume ?? (active ? stop : start)}>
        <Icon size={18} />{t(active ? "sight.stop" : "pitchMonitor.listen")}
      </button>
    </div>
    {error && <p role="alert">{t(`sight.${error}`)}</p>}
  </>;
}
