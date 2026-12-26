import { DurableObject } from "cloudflare:workers";
import type { Context } from "hono";
import { connectionOrigins } from "../connection/config";
import type { AppEnvironment, Env } from "../env";

type Score = { choirId: string; scoreId: string };

function room(env: Env, { choirId, scoreId }: Score) {
  return env.NOTE_EVENTS?.getByName(JSON.stringify([choirId, scoreId]));
}

export async function subscribe(context: Context<AppEnvironment>, score: Score) {
  const origins = connectionOrigins(context.env) ?? [new URL(context.env.BETTER_AUTH_URL).origin];
  if (!origins.includes(context.req.header("Origin") ?? "")) return context.body(null, 403);
  if (context.req.header("Upgrade")?.toLowerCase() !== "websocket") return context.body(null, 426);
  const sessionId = context.get("verifiedSessionId");
  if (!sessionId || sessionId !== context.req.query("session")) return context.body(null, 403);
  // Never forward arbitrary client headers, cookies or a client-selected method.
  const response = await room(context.env, score)?.fetch("https://notes.internal/", {
    headers: { Upgrade: "websocket", session: sessionId },
  });
  return response?.webSocket ? new Response(null, { status: 101, webSocket: response.webSocket }) : context.body(null, 503);
}

export function notifyReaders(context: Context<AppEnvironment>, score: Score) {
  const publish = async () => room(context.env, score)?.changed({ choirId: score.choirId, scoreId: score.scoreId });
  // The D1 commit is authoritative even if delivery fails. Retry once with a
  // fresh stub. The reader reconciles on reconnect and at a long safety interval.
  context.executionCtx.waitUntil(publish().catch(publish).catch(() => console.warn("note_notification_failed")));
}

export class NoteEvents extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  fetch(request: Request) {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(request.headers.get("session"));
    return new Response(null, { status: 101, webSocket: client });
  }

  async changed({ choirId, scoreId }: Score) {
    const sockets = this.ctx.getWebSockets();
    if (!sockets.length) return;
    // Validate the snapshot of recipients in one statement, including after
    // hibernation. Never signal a revoked session, even by closing it on edit.
    const ids = sockets.map(socket => socket.deserializeAttachment() as string);
    const { results } = await this.env.DB.prepare(`SELECT s.id FROM json_each(?) recipients
      CROSS JOIN session s ON s.id = recipients.value
      CROSS JOIN memberships m ON m.user_id = s.user_id AND m.choir_id = ?2 AND m.status = 'active'
      WHERE EXISTS (SELECT 1 FROM choirs WHERE id = ?2 AND purged_at IS NULL)
        AND EXISTS (SELECT 1 FROM scores WHERE id = ?3 AND choir_id = ?2
          AND trashed_at IS NULL AND purged_at IS NULL)
        AND s.expires_at > ?4 AND NOT EXISTS (SELECT 1 FROM user_lifecycle WHERE user_id = s.user_id)`)
      .bind(JSON.stringify([...new Set(ids)]), choirId, scoreId, Date.now()).all<{ id: string }>();
    const allowed = new Set(results.map(row => row.id));
    sockets.forEach((socket, index) => {
      if (!allowed.has(ids[index])) return;
      try { socket.send("changed"); } catch { socket.close(1011); }
    });
  }

  webSocketMessage(socket: WebSocket) { socket.close(1008); }
  webSocketClose(socket: WebSocket) { socket.close(); }
}
