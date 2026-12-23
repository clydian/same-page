/// <reference lib="esnext.typedarrays" />
import { dictationSeconds, questionLimit } from "../../src/shared/score-assistant";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppEnvironment, Env } from "../env";
import { resolveContextChoirReadAccess } from "../auth/choir-read-access";
import { limitDriveMutation } from "../security/drive-rate-limit";
import { assistantPreview } from "./preview";
import { configurations, freeAllocationExhausted } from "./responses";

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
  return wav.toBase64();
}

export const dictationRoutes = new Hono<AppEnvironment>();
dictationRoutes.post(
  "/choirs/:choirId/scores/:scoreId/assistant/dictate",
  bodyLimit({ maxSize: dictationSeconds * bytesPerSecond, onError: (c) => c.body(null, 413) }),
  async (c) => {
    c.header("Cache-Control", "private, no-store");
    const ai = c.env.AI;
    if (!ai || !dictationEnabled(c.env) || !configurations(c.env).length) return c.body(null, 503);
    const { choirId, scoreId } = c.req.param();
    const { access } = await resolveContextChoirReadAccess(c, choirId);
    if (access.kind !== "membership" || !(await assistantPreview(c.env, access.membership.userId))) return c.body(null, 403);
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
    if (pcm.length < bytesPerSecond / 4 || pcm.length % 2 || pcm.length > dictationSeconds * bytesPerSecond)
      return c.body(null, 400);
    try {
      c.req.raw.signal.throwIfAborted();
      const output = await ai.run("@cf/openai/whisper-large-v3-turbo", {
        audio: wavAudio(pcm),
        task: "transcribe",
        vad_filter: true,
      });
      const text = output.text?.trim();
      if (!text || text.length > questionLimit) return c.body(null, 422);
      return c.json({ text });
    } catch (error) {
      if (freeAllocationExhausted(error)) return c.json({ sharedQuota: true }, 429);
      return c.body(null, 502);
    }
  },
);
