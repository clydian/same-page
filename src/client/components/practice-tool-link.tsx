import { useContext } from "react";
import { Link } from "react-router-dom";
import { useMessages } from "../../i18n";
import { PianoLinkContext } from "../piano/use-piano-display";
import { MechanicalMetronome, PianoKeys } from "./tool-icons";

export function PracticeToolLink({ tool, drive = "", experience = false }: {
  tool: "metronome" | "piano"; drive?: string; experience?: boolean;
}) {
  const t = useMessages("practice");
  const pianoLink = useContext(PianoLinkContext);
  const piano = tool === "piano";
  const Icon = piano ? PianoKeys : MechanicalMetronome;
  return <li><Link className="workspace-tool" {...(piano ? pianoLink : null)} to={`${drive}/tools/${tool}${experience ? "?experience=1" : ""}`}>
    <Icon size={40} strokeWidth={1.6} aria-hidden="true" />
    <strong>{piano ? t("piano.title") : t("metronome")}</strong>
  </Link></li>;
}
