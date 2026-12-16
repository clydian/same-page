import { Minus, Play, Plus, Square } from "lucide-react";
import { useMemo, useState } from "react";
import { useMessages } from "../../i18n";
import { commonMeters, maxBpm, metronomePattern, minBpm } from "../metronome/pattern";
import { useMetronomeAudio } from "../metronome/use-metronome-audio";

export default function ReaderMetronome() {
  const t = useMessages("practice");
  const [bpm, setBpm] = useState(120);
  const [meter, setMeter] = useState(2);
  const pattern = useMemo(() => metronomePattern(commonMeters[meter], "off"), [meter]);
  const { running, pulse, audioError, toggle } = useMetronomeAudio(bpm, pattern.pulses);
  const Icon = running ? Square : Play;
  return <>
    <div className="reader-tool-row">
      <select aria-label={t("standaloneMetronome.meter")} value={meter} onChange={event => setMeter(Number(event.target.value))}>
        {commonMeters.map(({ numerator, denominator }, index) =>
          <option key={index} value={index}>{numerator}/{denominator}</option>)}
      </select>
      <button type="button" aria-label={t("standaloneMetronome.slower", { amount: 1 })}
        disabled={bpm <= minBpm} onClick={() => setBpm(bpm - 1)}><Minus size={18} /></button>
      <strong>{t("standaloneMetronome.tapBpm", { bpm })}</strong>
      <button type="button" aria-label={t("standaloneMetronome.faster", { amount: 1 })}
        disabled={bpm >= maxBpm} onClick={() => setBpm(bpm + 1)}><Plus size={18} /></button>
      <button type="button" className="primary-button" onClick={() => void toggle()}
        aria-label={t(running ? "standaloneMetronome.stop" : "standaloneMetronome.start")}><Icon size={19} /></button>
    </div>
    <div className="reader-beats" aria-hidden="true">
      {pattern.groups.map((_, index) => <span key={index} data-active={pulse?.beat === index || undefined} />)}
    </div>
    {audioError && <p role="alert">{t("standaloneMetronome.audioError")}</p>}
  </>;
}
