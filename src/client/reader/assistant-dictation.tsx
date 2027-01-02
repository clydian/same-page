import { diagnosticWrite } from "../diagnostics/diagnostics";
import { assistantResetTime } from "./assistant-reset";
import { dictationSeconds, questionLimit } from "../../shared/score-assistant";
import { useEffect, useRef, useState } from "react";
import { Mic, Check, X } from "lucide-react";
import { useMessages } from "../../i18n";
import { checkMicrophoneSupport, requestRecordingMicrophone } from "../playback/microphone";
import { pcm16 } from "../playback/pcm-audio";
import { watchCapture } from "../sight-singing/capture-progress";
import workletUrl from "../sight-singing/capture-processor.js?url&no-inline";

const rate = 16000;

// Keep live capture at the device rate, as in the pitch monitor. Only the
// upload needs 16 kHz. Let Web Audio filter and resample the completed take.
type Take = {
  chunks: Float32Array<ArrayBuffer>[];
  count: number;
  sampleRate: number;
};

async function encode({ chunks, count, sampleRate }: Take) {
  if (count < sampleRate / 4) throw Error();
  const offline = new OfflineAudioContext(1, Math.round((count * rate) / sampleRate), rate);
  const buffer = offline.createBuffer(1, count, sampleRate);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.copyToChannel(chunk, 0, offset);
    offset += chunk.length;
  }
  const source = offline.createBufferSource();
  source.buffer = buffer;
  source.connect(offline.destination);
  source.start();
  const pcm = pcm16((await offline.startRendering()).getChannelData(0));
  if (!new Int16Array(pcm).some(Boolean)) throw Error();
  return pcm;
}

async function capture(
  parent: AbortSignal,
  onReady: (finish: () => void) => void,
  onTime: (seconds: number, level: number) => void,
) {
  checkMicrophoneSupport();
  parent.throwIfAborted();
  const context = new AudioContext();
  const { sampleRate } = context;
  const microphone = requestRecordingMicrophone(parent);
  const { signal } = microphone;
  let node: AudioWorkletNode | undefined;
  let watchdog: ReturnType<typeof watchCapture> | undefined;
  try {
    return await new Promise<Take>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      void context.resume().catch(reject);
      void Promise.all([microphone.stream, context.audioWorklet.addModule(workletUrl)])
        .then(([opened]) => {
          if (signal.aborted || context.state === "closed") return;
          const recorder = (node = new AudioWorkletNode(context, "sight-singing-capture", {
            channelCount: 1,
            channelCountMode: "explicit",
            outputChannelCount: [1],
            processorOptions: {
              beatFrames: 0,
              beats: 0,
              durationFrames: sampleRate * dictationSeconds,
              chunkFrames: Math.round(sampleRate / 20),
            },
          }));
          const chunks: Float32Array<ArrayBuffer>[] = [];
          let count = 0;
          watchdog = watchCapture(0, reject);
          recorder.onprocessorerror = reject;
          recorder.port.onmessage = ({ data }) => {
            watchdog?.progress();
            if (!count) onReady(() => recorder.port.postMessage({ finishAt: 0 }));
            chunks.push(data.samples);
            count += data.samples.length;
            let peak = 0;
            for (const value of data.samples) peak = Math.max(peak, Math.abs(value));
            onTime(Math.floor(count / sampleRate), Math.min(1, Math.sqrt(peak)));
            if (data.done) resolve({ chunks, count, sampleRate });
          };
          context.createMediaStreamSource(opened).connect(recorder).connect(context.destination);
          if (context.state !== "running") return context.resume();
        })
        .catch(reject);
    });
  } finally {
    watchdog?.stop();
    node?.port.close();
    node?.disconnect();
    microphone.stop();
    if (context.state !== "closed") void context.close().catch(() => {});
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
  const [error, fail] = useState<"voiceError" | "transcriptionError" | "limit" | "sharedQuota">();
  const stop = useRef<() => void>(undefined);
  useEffect(() => {
    const abort = () => current.current?.abort();
    window.addEventListener("pagehide", abort);
    const cancel = () => {
      if (document.hidden) abort();
    };
    document.addEventListener("visibilitychange", cancel);
    return () => {
      window.removeEventListener("pagehide", abort);
      document.removeEventListener("visibilitychange", cancel);
      abort();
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
    let failure: "voiceError" | "transcriptionError" = "voiceError";
    try {
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout((dictationSeconds + 15) * 1000),
      ]);
      const take = await capture(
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
      setPhase("convert");
      const pcm = await encode(take);
      signal.throwIfAborted();
      failure = "transcriptionError";
      const response = await diagnosticWrite(path + "/assistant/dictate", {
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
      if (!response.ok) throw Error();
      const { text } = await response.json();
      controller.signal.throwIfAborted();
      if (typeof text !== "string" || !text.trim()) throw Error();
      const next = [question.trimEnd(), text.trim()].filter(Boolean).join(" ");
      if (next.length > questionLimit) throw Error();
      edit(next);
    } catch {
      if (!controller.signal.aborted) fail(failure);
    } finally {
      if (current.current === controller) {
        stop.current = undefined;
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
