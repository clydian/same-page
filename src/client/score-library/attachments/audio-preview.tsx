import { FileAudio } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useMessages } from "../../../i18n";
import { formatBytes } from "../library-format";

export default function AudioPreview({ url, sizeBytes, label, onError }: {
  url: string; sizeBytes: number; label?: string; onError?: () => void;
}) {
  const t = useMessages("library");
  const [failed, setFailed] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const resume = useRef<{ time: number; playing: boolean; speed: number; volume: number } | null>(null);
  useEffect(() => {
    const player = audio.current;
    if (!player) return;
    player.src = url;
    return () => {
      if (player.readyState >= HTMLMediaElement.HAVE_METADATA) {
        resume.current = { time: player.currentTime, playing: !player.paused, speed: player.playbackRate, volume: player.volume };
      }
      player.pause();
      player.removeAttribute("src");
      player.load();
    };
  }, [url]);
  function handleError() {
    if (onError) onError();
    else setFailed(true);
  }
  return <div className="attachment-audio">
    <div className="attachment-audio-art"><FileAudio size={36} strokeWidth={1.3} aria-hidden="true" /></div>
    <p>{formatBytes(sizeBytes)}</p>
    <audio ref={audio} aria-label={label} crossOrigin="use-credentials" controls controlsList="nodownload" preload="metadata"
      onLoadedMetadata={() => {
        setFailed(false);
        const previous = resume.current;
        const player = audio.current;
        if (!previous || !player) return;
        player.currentTime = previous.time;
        player.playbackRate = previous.speed;
        player.volume = previous.volume;
        if (previous.playing) void player.play().catch(handleError);
        resume.current = null;
      }} onError={handleError} />
    {failed && <p role="status">{t("attachmentIfCurrentDeviceCannot")}</p>}
  </div>;
}
