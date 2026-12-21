import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppEnvironment, Env } from "../env";
import { resolveContextChoirReadAccess } from "../auth/choir-read-access";
import { limitDriveMutation } from "../security/drive-rate-limit";
import { configuration } from "./responses";

export function dictationEnabled(env: Env) {
  return env.ASSISTANT_DICTATION === "1" && !!env.AI;
}

// Accept only raw mono PCM16 at 16 kHz. Rebuilding the container here bounds
// duration even when the client lies about sample rate or compression.
const bytesPerSecond = 32000;
export function wavAudio(pcm: Uint8Array) {
  const wav = new Uint8Array(44 + pcm.length);
  const view = new DataView(wav.buffer);
  wav.set(new TextEncoder().encode("RIFF    WAVEfmt "));
  view.setUint32(4, 36 + pcm.length, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, bytesPerSecond, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  wav.set(new TextEncoder().encode("data"), 36);
  view.setUint32(40, pcm.length, true);
  wav.set(pcm, 44);
  let binary = "";
  for (let i = 0; i < wav.length; i += 8192) binary += String.fromCharCode(...wav.subarray(i, i + 8192));
  return btoa(binary);
}

export const dictationRoutes = new Hono<AppEnvironment>();
dictationRoutes.post(
  "/choirs/:choirId/scores/:scoreId/assistant/dictate",
  bodyLimit({ maxSize: 30 * bytesPerSecond, onError: (c) => c.body(null, 413) }),
  async (c) => {
    c.header("Cache-Control", "private, no-store");
    const ai = c.env.AI;
    if (!ai || !dictationEnabled(c.env) || !configuration(c.env)) return c.body(null, 503);
    const { choirId, scoreId } = c.req.param();
    const { access } = await resolveContextChoirReadAccess(c, choirId);
    if (access.kind !== "membership") return c.body(null, 403);
    const limited = await limitDriveMutation(c, access.membership.userId, "assistant-dictation", 6);
    if (limited) return limited;
    const version = c.req.header("X-Score-Version");
    if (
      !version ||
      !(await c.env.DB.prepare(
        "SELECT 1 FROM scores WHERE id=? AND choir_id=? AND current_version_id=? AND trashed_at IS NULL AND purged_at IS NULL",
      )
        .bind(scoreId, choirId, version)
        .first())
    )
      return c.body(null, 403);
    if (c.req.header("Content-Type") !== "application/octet-stream") return c.body(null, 415);
    const pcm = new Uint8Array(await c.req.arrayBuffer());
    if (pcm.length < bytesPerSecond / 4 || pcm.length % 2 || pcm.length > 30 * bytesPerSecond)
      return c.body(null, 400);
    // One reservation per attempt across all users, keyed by UTC calendar day.
    const day = new Date().toISOString().slice(0, 10);
    const exhausted = await limitDriveMutation(c, day, "assistant-dictation-budget", 300, 86400000);
    if (exhausted) return exhausted;
    try {
      c.req.raw.signal.throwIfAborted();
      const output = await ai.run("@cf/openai/whisper-large-v3-turbo", {
        audio: wavAudio(pcm),
        task: "transcribe",
        vad_filter: true,
      });
      const text = output.text?.trim();
      if (!text || text.length > 400) return c.body(null, 422);
      return c.json({ text });
    } catch {
      return c.body(null, 502);
    }
  },
);
