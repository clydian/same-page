import { assistantResetTime } from "./assistant-reset";
import { dictationSeconds, questionLimit } from "../../shared/score-assistant";
import { useEffect, useRef, useState } from "react";
import { Mic, Check, X } from "lucide-react";
import { useMessages } from "../../i18n";
import { checkMicrophoneSupport, requestRecordingMicrophone } from "../playback/microphone";
import workletUrl from "../sight-singing/capture-processor.js?url&no-inline";

const rate = 16000;
async function capture(
  parent: AbortSignal,
  onReady: (finish: () => void) => void,
  onTime: (seconds: number, level: number) => void,
) {
  checkMicrophoneSupport();
  parent.throwIfAborted();
  const context = new AudioContext({ sampleRate: rate });
  const microphone = requestRecordingMicrophone(parent);
  const { signal } = microphone;
  const close = () => {
    microphone.stop();
    if (context.state !== "closed") void context.close();
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    const [opened] = await Promise.race([
      Promise.all([microphone.stream, context.resume(), context.audioWorklet.addModule(workletUrl)]),
      new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      ),
    ]);
    signal.throwIfAborted();
    if (context.sampleRate !== rate) throw Error();
    const node = new AudioWorkletNode(context, "sight-singing-capture", {
      channelCount: 1,
      channelCountMode: "explicit",
      outputChannelCount: [1],
      processorOptions: {
        beatFrames: 0,
        beats: 0,
        durationFrames: rate * dictationSeconds,
        chunkFrames: 800,
      },
    });
    const samples = new Int16Array(rate * dictationSeconds);
    let count = 0;
    return await new Promise<Int16Array<ArrayBuffer>>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      node.onprocessorerror = reject;
      node.port.onmessage = ({ data }) => {
        for (const value of data.samples)
          samples[count++] = Math.round(Math.min(1, Math.max(-1, value)) * 32767);
        let peak = 0;
        for (const value of data.samples) peak = Math.max(peak, Math.abs(value));
        onTime(Math.floor(count / rate), Math.min(1, Math.sqrt(peak)));
        if (data.done) resolve(samples.slice(0, count));
      };
      context.createMediaStreamSource(opened).connect(node).connect(context.destination);
      onReady(() => node.port.postMessage({ finishAt: 0 }));
    });
  } finally {
    signal.removeEventListener("abort", close);
    close();
  }
}

type Props = {
  path: string;
  version: string;
  question: string;
  edit: (text: string) => void;
  busy: (active: boolean) => void;
};
export function Dictation({ path, version, question, edit, busy }: Props) {
  const t = useMessages("reader");
  const current = useRef<AbortController | null>(null);
  const [phase, setPhase] = useState<"start" | "record" | "convert">();
  const [levels, wave] = useState<number[]>([]);
  const [seconds, time] = useState(0);
  const [error, fail] = useState<"voiceError" | "limit" | "sharedQuota">();
  const stop = useRef<() => void>(undefined);
  useEffect(() => {
    const cancel = () => {
      if (document.hidden) current.current?.abort();
    };
    document.addEventListener("visibilitychange", cancel);
    return () => {
      document.removeEventListener("visibilitychange", cancel);
      current.current?.abort();
    };
  }, []);
  async function start() {
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    busy(true);
    fail(undefined);
    time(0);
    wave([]);
    setPhase("start");
    try {
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout((dictationSeconds + 15) * 1000),
      ]);
      const pcm = await capture(
        signal,
        (finish) => {
          stop.current = finish;
          setPhase("record");
        },
        (second, level) => {
          time(second);
          wave((v) => [...v.slice(-39), level]);
        },
      );
      signal.throwIfAborted();
      if (pcm.length < rate / 4) throw Error();
      setPhase("convert");
      const response = await fetch(path + "/assistant/dictate", {
        method: "POST",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
        body: pcm,
        headers: { "Content-Type": "application/octet-stream", "X-Score-Version": version },
        redirect: "error",
        cache: "no-store",
      });
      if (response.status === 429) {
        const data = await response.json().catch(() => null);
        if (!controller.signal.aborted) fail(data?.sharedQuota === true ? "sharedQuota" : "limit");
        return;
      }
      if (!response.ok) throw Error("voiceError");
      const { text } = await response.json();
      controller.signal.throwIfAborted();
      if (typeof text !== "string" || !text.trim()) throw Error();
      const next = [question.trimEnd(), text.trim()].filter(Boolean).join(" ");
      if (next.length > questionLimit) throw Error();
      edit(next);
    } catch {
      if (!controller.signal.aborted) fail("voiceError");
    } finally {
      if (current.current === controller) {
        current.current = null;
        setPhase(undefined);
        busy(false);
      }
    }
  }
  return (
    <>
      {!phase ? (
        <button
          className="sa-mic"
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          title={t("assistant.voiceNotice")}
          aria-label={t("assistant.dictate")}
          onClick={() => void start()}
        >
          <Mic size={20} />
        </button>
      ) : (
        <>
          <button type="button" aria-label={t("cancel")} onClick={() => current.current?.abort()}>
            <X size={18} />
          </button>
          {phase === "record" ? (
            <>
              <span className="sa-wave" aria-label={t("assistant.recording")}>
                {Array.from({ length: 40 }, (_, i) => (
                  <i key={i} style={{ height: 3 + 25 * (levels[i + levels.length - 40] ?? 0) }} />
                ))}
              </span>
              <time>
                {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
              </time>
            </>
          ) : (
            <span role="status">{phase === "convert" ? t("assistant.converting") : "…"}</span>
          )}
          {phase === "record" && (
            <button
              type="button"
              className="sa-mic"
              aria-label={t("assistant.stop")}
              onClick={() => stop.current?.()}
            >
              <Check size={19} />
            </button>
          )}
        </>
      )}
      {error && <small role="alert">{t(`assistant.${error}`, assistantResetTime())}</small>}
    </>
  );
}
