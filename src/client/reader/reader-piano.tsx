import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useMessages } from "../../i18n";
import { middleC, octaveWidth, whiteKeys } from "../piano/keyboard-range";
import { PianoKeyboard } from "../piano/piano-keyboard";
import { usePianoVoices } from "../piano/use-piano-voices";
import "../piano/piano.css";
import { useElementSize } from "./use-element-size";

export default function ReaderPiano({ hidden }: { hidden: boolean }) {
  const t = useMessages("practice");
  const frame = useRef<HTMLDivElement>(null);
  const { width } = useElementSize(frame);
  const voices = usePianoVoices();
  const releaseKeys = useEffectEvent(() => voices.reset());
  useEffect(() => { if (hidden) releaseKeys(); }, [hidden]);
  const [offset, setOffset] = useState(0);
  const count = Math.min(22, Math.max(octaveWidth, Math.floor(width / 44)));
  const last = whiteKeys.length - count;
  const base = count >= 15 ? middleC - octaveWidth : middleC;
  const start = Math.max(0, Math.min(last, base + offset));

  function shift(step: number) {
    voices.reset();
    setOffset(Math.max(0, Math.min(last, start + step)) - base);
  }

  return <div className="reader-piano" ref={frame}>
    <div className="reader-piano-shift">
      <button type="button" aria-label={t("piano.lowerOctave")} disabled={!start}
        onClick={() => shift(-octaveWidth)}><ChevronLeft size={20} /></button>
      <button type="button" aria-label={t("piano.higherOctave")} disabled={start === last}
        onClick={() => shift(octaveWidth)}><ChevronRight size={20} /></button>
    </div>
    {voices.audioError && <p role="alert">{t("piano.audioError")}</p>}
    {voices.loading && <span className="visually-hidden" role="status">{t("piano.loading")}</span>}
    <PianoKeyboard start={start} width={count} row="lower" single voices={voices} />
  </div>;
}
