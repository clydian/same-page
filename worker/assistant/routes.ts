import { createUIMessageStream, createUIMessageStreamResponse } from "ai";
import { lesson, type ScoreTool } from "./lesson";
import { assistantPreview, qualityBucket } from "./preview";
import { dictationEnabled, dictationRoutes } from "./dictation";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppEnvironment } from "../env";
import { resolveContextChoirReadAccess } from "../auth/choir-read-access";
import { limitDriveMutation } from "../security/drive-rate-limit";
import { supportsMusicXml } from "../attachments/protocol";
import { signHmac, verifyHmac, encodeBase64Url, decodeBase64Url } from "../security/crypto";
import { assistantStreamMs, selection, type Evidence, type Checkpoint } from "../../src/shared/score-assistant";
import { materialVersions, authorize, catalog, readMaterials, SourceDenied } from "./materials";
import {
  validateWidgets,
  analyze,
  configurations,
  freeAllocationExhausted,
  PageNeeded,
  type Reading,
} from "./responses";
import { hashRateLimitIdentity } from "../security/rate-limit";
import { extract, parseScore, maxScoreBytes, openScore } from "./passage";

type Charge = { points: number; midnight: number };

// Adjust just this reservation. A late completion cannot debit or refund the next UTC day.
export async function adjustCharge(
  db: D1Database,
  account: string,
  cap: number,
  charge: Charge,
  points: number,
) {
  return db
    .prepare(
      "UPDATE rate_limits SET count=MIN(?1,count-?2+?3) WHERE key=?4 AND window_expires_at=?5 AND count>=?2 RETURNING count",
    )
    .bind(cap, charge.points, points, account, charge.midnight)
    .first<number>("count");
}

// A score upload belongs to the score, but never overrides an explicit PDF version.
export function notationOptions<T extends { id: string | null; linked: string | null }>(
  rows: T[],
  version: string,
) {
  const linked = rows.filter((r) => r.linked === version);
  return linked.length ? linked : rows.filter((r) => r.id && !r.linked);
}

export const assistantRoutes = new Hono<AppEnvironment>();
assistantRoutes.route("/", dictationRoutes);

assistantRoutes.post(
  "/choirs/:choirId/scores/:scoreId/assistant",
  bodyLimit({ maxSize: 604096, onError: (c) => c.body(null, 413) }),
  async (c) => {
    c.header("Cache-Control", "private, no-store");
    const available = configurations(c.env);
    if (!available.length) return c.json({ category: "disabled" }, 503);
    const { choirId, scoreId } = c.req.param();
    const { access } = await resolveContextChoirReadAccess(c, choirId);
    if (access.kind !== "membership" || !supportsMusicXml(c)) return c.body(null, 403);
    const user = access.membership.userId;
    if (!(await assistantPreview(c.env, user))) return c.body(null, 403);

    const input = selection.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.body(null, 400);
    const {
      page,
      version,
      measures,
      image,
      question,
      call,
      materials = [],
      model,
      history,
      checkpoint,
      region,
    } = input.data;
    const modern = !!input.data.protocol && c.req.header("Accept") === "text/event-stream";
    const quality = input.data.quality && !!qualityBucket(c.env, user);
    const probeOnly = modern && !question;
    const { notationId } = input.data;
    const supportsCatalog = input.data.protocol === 3 && input.data.catalog === 1;
    const picker = modern && input.data.protocol === 3 && notationId !== undefined;
    if (notationId && (!picker || !question || region)) return c.body(null, 400);
    const limited = await limitDriveMutation(
      c,
      user,
      probeOnly ? "assistant-probe" : "assistant",
      probeOnly ? 30 : 10,
    );
    if (limited) return limited;
    const config = model ? available.find((option) => option.model === model) : available[0];
    if (!config) return c.body(null, 400);
    const cap = Number(c.env.ASSISTANT_DAILY_POINTS || 100);
    if (!Number.isSafeInteger(cap) || cap < 0) return c.body(null, 503);
    const account = cap ? await hashRateLimitIdentity("assistant-points:" + user, c.env.INVITE_SECRET) : null;
    async function readBalance() {
      if (!account) return;
      const usage = await c.env.DB.prepare(
        "SELECT count FROM rate_limits WHERE key=? AND window_expires_at>?",
      )
        .bind(account, Date.now())
        .first<number>("count");
      return { remaining: Math.max(0, cap - (usage ?? 0)), total: cap };
    }
    let quota = await readBalance();
    let lastCharge: Charge | undefined;
    const reconcile = async (points: number) => {
      if (!account || !lastCharge) return;
      const charge = lastCharge;
      lastCharge = undefined;
      if (points === charge.points && Date.now() < charge.midnight) return;
      const spent = await adjustCharge(c.env.DB, account, cap, charge, points);
      quota =
        spent === null || Date.now() >= charge.midnight
          ? await readBalance()
          : { remaining: cap - spent, total: cap };
    };
    config.settle = reconcile;
    config.spend = async (points) => {
      if (points > cap && account) throw c.json({ quota: await readBalance() }, 429);
      if (!account) return;
      const now = Date.now(),
        midnight = (Math.floor(now / 86400000) + 1) * 86400000;
      const spent = await c.env.DB.prepare(
        `INSERT INTO rate_limits(key,count,window_expires_at) VALUES (?,?,?)
          ON CONFLICT(key) DO UPDATE SET count=CASE WHEN rate_limits.window_expires_at<=? THEN excluded.count ELSE rate_limits.count+excluded.count END,
          window_expires_at=excluded.window_expires_at
          WHERE rate_limits.window_expires_at<=? OR rate_limits.count+excluded.count<=? RETURNING count`,
      )
        .bind(account, points, midnight, now, now, cap)
        .first<number>("count");
      if (spent === null) throw c.json({ quota: await readBalance() }, 429);
      lastCharge = { points, midnight };
      quota = { remaining: cap - spent, total: cap };
    };
    const models = available.map((option) => option.model);
    if (
      (!question && (measures || image || materials.length || call || history || checkpoint || region)) ||
      (region && (!image || measures)) ||
      (call && !materials.length && !(modern && call.scorePage)) ||
      new Set(materials.map((m) => m.id)).size !== materials.length ||
      materials.some((m, i) =>
        m.kind === "pdf" && call?.refs.includes(i + 1)
          ? !m.page || m.page !== call.pdfPage || !m.image || !validCrop(m.image)
          : !!(m.page || m.image),
      ) ||
      (measures && new Set(measures).size !== measures.length)
    )
      return c.body(null, 400);
    if ((image?.length ?? 0) + materials.reduce((sum, m) => sum + (m.image?.length ?? 0), 0) > 600000)
      return c.body(null, 413);
    const candidates = await c.env.DB.prepare(
      `SELECT s.file_name,a.name,a.kind,a.revision,v.page_count,a.id, a.source_pdf_version_id AS linked, f.object_key, f.size_bytes, f.etag
      FROM scores s JOIN score_versions v ON v.id=s.current_version_id AND v.score_id=s.id AND v.choir_id=s.choir_id
      LEFT JOIN score_attachments a ON a.score_id=s.id AND a.choir_id=s.choir_id
        AND (a.source_pdf_version_id=v.id OR (?4=1 AND (a.source_pdf_version_id IS NOT NULL OR a.source<>'generated'))) AND (a.kind='musicxml' OR (?6=1 AND a.kind='audio')) AND a.trashed_at IS NULL AND a.purged_at IS NULL
      LEFT JOIN score_attachment_files f ON f.id=a.current_file_id AND f.attachment_id=a.id
        AND f.choir_id=s.choir_id AND f.state='ready' AND f.purged_at IS NULL
      WHERE s.choir_id=?1 AND s.id=?2 AND s.trashed_at IS NULL AND s.purged_at IS NULL
        AND v.id=?3 AND v.state='ready' AND v.page_count>=?5
      ORDER BY a.source='generated' DESC, a.updated_at DESC, a.id LIMIT 100`,
    )
      .bind(choirId, scoreId, version, modern ? 1 : 0, page, supportsCatalog && modern ? 1 : 0)
      .all<{
        file_name: string;
        name: string;
        kind: string | null;
        revision: number;
        page_count: number;
        linked: string | null;
        id: string | null;
        object_key: string | null;
        size_bytes: number;
        etag: string;
      }>();
    const base = candidates.results[0];
    if (!base) return c.body(null, 403);
    // Share the existing membership/version-scoped lookup. Recordings never
    // become notation candidates, model inputs or read_sources references.
    const audioFiles = candidates.results.flatMap(({ kind, id, revision, name, object_key, etag }) =>
      kind === "audio" && id && object_key && etag ? [{ id, revision, name }] : [],
    );
    const notationRows = candidates.results.filter((r) => r.kind !== "audio");
    const files = notationOptions(notationRows, version);
    const selected = notationId
      ? files.find((file) => file.id === notationId)
      : files.length === 1 || (!picker && files[0]?.linked)
        ? files[0]
        : undefined;
    if (notationId && !selected) return c.body(null, 403);
    const row = selected ?? { ...base, id: null, etag: null };
    const outdated = !files.length && notationRows.some((file) => file.linked && file.linked !== version);
    const streaming = c.req.header("Accept") === "text/event-stream";
    const scope = { choirId, scoreId, version, page, user, membershipId: access.membership.id };
    const rows = modern || !question || materials.length ? await catalog(c.env, scope) : [];
    const options = rows.map(({ id, kind, revision, name }) => ({ id, kind, revision, name }));
    // The local encryption key is issued only after membership and score checks.
    // It never enters the prompt, the request payload or device storage.
    const vault = probeOnly
      ? encodeBase64Url(
          await signHmac(
            c.env.INVITE_SECRET,
            "assistant-local-v1",
            JSON.stringify([user, scope.membershipId, choirId, scoreId, version]),
          ),
        )
      : undefined;
    const proof = modern
      ? encodeBase64Url(
          await signHmac(
            c.env.INVITE_SECRET,
            "assistant-evidence-v1",
            JSON.stringify([
              files[0]?.id,
              files[0]?.etag,
              files.length > 1 ? files.map((f) => [f.id, f.etag, f.name]) : null,
              await materialVersions(c.env, scope),
            ]),
          ),
        )
      : undefined;
    // Revalidate the reader's in-memory conversation before restoring or replaying it.
    const context =
      streaming && (!question || input.data.context)
        ? encodeBase64Url(
            await signHmac(
              c.env.INVITE_SECRET,
              "assistant-context",
              JSON.stringify(modern ? [scope, proof, options] : [scope, row.etag, options]),
            ),
          )
        : undefined;
    // A note can change between the probe and inference. Keep rejecting the
    // stale request, but let v3 readers recheck access before discarding input.
    if (input.data.context && input.data.context !== context)
      return picker ? c.json({ category: "contextChanged" }, 403) : c.body(null, 403);
    function sealCall(operation: typeof call) {
      return JSON.stringify([
        context,
        config?.model,
        question,
        history,
        materials.map((m) => [m.kind, m.id, m.revision]),
        operation,
        ...(notationId ? [notationId] : []),
      ]);
    }
    const onlyMaterials = !!question && !image && !measures;
    let info: Evidence = { source: "pdf", reason: "absent" };
    let score: ScoreTool | undefined;
    let notation = selected
      ? "linked"
      : files.length
        ? "ambiguous"
        : outdated && picker
          ? "outdated"
          : "absent";
    if (modern) {
      if (!region && row.id) {
        if (!row.object_key || !row.etag) return c.body(null, 403);
        if (row.size_bytes > maxScoreBytes) notation = "oversized";
        else {
          const key = row.object_key;
          let loaded: ReturnType<typeof openScore> | null | undefined;
          score = {
            name: row.name,
            async read(query, budget) {
              if (loaded === null) return { issue: "parse" as const };
              if (!loaded) {
                const file = await c.env.SCORES_BUCKET.get(key);
                if (!file || file.size !== row.size_bytes || ![file.etag, file.httpEtag].includes(row.etag))
                  throw new SourceDenied();
                const bytes = new Uint8Array(await file.arrayBuffer());
                try {
                  loaded = openScore(bytes, supportsCatalog);
                } catch {
                  loaded = null;
                  return { issue: "parse" as const };
                }
              }
              return loaded(query, budget);
            },
          };
        }
      }
      if (!question)
        return c.json({
          source: score ? "xml" : "pdf",
          ...(!score ? { reason: "absent" } : {}),
          notation,
          audioFiles: audioFiles.length ? audioFiles : undefined,
          notationFiles: picker ? files.map(({ id, name }) => ({ id, name })) : undefined,
          quality: quality || undefined,
          vault,
          proof,
          context,
          materials: options,
          models,
          quota,
          dictation: dictationEnabled(c.env),
        });
      if (measures || !!image !== !!(region || call?.scorePage) || !input.data.context || checkpoint)
        return c.body(null, 400);
      if (
        call &&
        (!input.data.ticket ||
          !(call.scorePage || call.pdfPage) ||
          !(await verifyHmac(
            c.env.INVITE_SECRET,
            "assistant-call",
            sealCall(call),
            decodeBase64Url(input.data.ticket) ?? new Uint8Array(),
          )))
      )
        return c.body(null, 403);
      info = image ? { source: "pdf", reason: region ? "region" : "page" } : { source: "materials" };
    } else if (region) {
      // A user-selected picture or PDF rectangle is always visual evidence, even on a score with XML.
      if (row.id && (!row.object_key || !row.etag)) return c.body(null, 403);
      info = { source: "pdf", reason: "region" };
    } else if (onlyMaterials) info = { source: "materials" };
    else if (streaming && image && !measures) info = { source: "pdf", reason: "page" };
    else if (row.id) {
      if (!row.object_key || !row.etag) return c.body(null, 403);
      info = { source: "pdf", reason: "parse" };
      if (row.size_bytes <= 262144) {
        const object = await c.env.SCORES_BUCKET.get(row.object_key);
        if (!object || object.size !== row.size_bytes || ![object.etag, object.httpEtag].includes(row.etag))
          return c.body(null, 403);
        const bytes = new Uint8Array(await object.arrayBuffer());
        try {
          const parts = parseScore(bytes);
          if (!question)
            return c.json({
              context,
              source: "xml",
              materials: options,
              models,
              quota,
              dictation: dictationEnabled(c.env),
            });
          if (!measures) return c.body(null, 409);
          const bars = measures.map((n) => extract(parts, n));
          if (bars.some((b) => !b)) return c.body(null, 422);
          if (image) return c.body(null, 409);
          info = { source: "xml", bars: bars.filter((b) => b !== null) };
        } catch {
          // Only parsing errors can trigger a new, explicitly confirmed image request.
          if (question && !image) return c.body(null, 415);
        }
      }
    }
    if (!question)
      return c.json({
        context,
        ...info,
        materials: options,
        models,
        quota,
        dictation: dictationEnabled(c.env),
      });
    if (info.source === "pdf" && !image) return c.body(null, 409);
    if (image && !validCrop(image)) return c.body(null, 400);
    // A short per-account lease across isolates. Never remove a newer request's lease.
    const lock = await hashRateLimitIdentity("assistant-busy:" + user, c.env.INVITE_SECRET);
    const deadlineMs = modern ? assistantStreamMs : 35_000;
    const now = Date.now(),
      expires = now + deadlineMs + 10_000;
    const lease = await c.env.DB.prepare(
      `INSERT INTO rate_limits (key,count,window_expires_at) VALUES (?,1,?)
      ON CONFLICT(key) DO UPDATE SET window_expires_at=excluded.window_expires_at
      WHERE rate_limits.window_expires_at<=?`,
    )
      .bind(lock, expires, now)
      .run();
    if (!lease.meta.changes)
      return streaming ? c.json({ busy: true, quota: await readBalance() }, 429) : c.body(null, 429);
    const disconnect = new AbortController();
    const run = async () => {
      try {
        const reading: Reading | undefined =
          modern || materials.length
            ? {
                resume: call,
                hasAudio: audioFiles.length > 0,
                entries: authorize(rows, materials).map(({ kind, name }, i) => ({
                  kind,
                  name,
                  page: kind === "markdown" ? undefined : kind === "pdf" ? materials[i].page : page,
                })),
                used: [],
                read: async (indices) => {
                  return indices.length
                    ? readMaterials(c.env, scope, materials, indices)
                    : modern
                      ? []
                      : [{ type: "input_text", text: "No sources requested." }];
                },
              }
            : undefined;
        const signal = AbortSignal.any([disconnect.signal, c.req.raw.signal, AbortSignal.timeout(deadlineMs)]);
        if (modern && reading) {
          const result = await lesson(
            config,
            question,
            history ?? [],
            page,
            row.page_count,
            score,
            reading,
            image,
            signal,
            async () => {
              const fresh = await resolveContextChoirReadAccess(c, choirId);
              if (fresh.access.kind !== "membership" || fresh.access.membership.id !== scope.membershipId)
                throw new SourceDenied();
              const ok = await c.env.DB.prepare(
                `SELECT 1 FROM scores s JOIN memberships m ON m.choir_id=s.choir_id
             WHERE s.id=?1 AND s.current_version_id=?2 AND s.trashed_at IS NULL AND s.purged_at IS NULL
             AND m.id=?3 AND m.status='active' AND (?4 IS NULL OR EXISTS (SELECT 1 FROM score_attachments a JOIN score_attachment_files f ON f.id=a.current_file_id WHERE a.id=?4 AND a.score_id=s.id AND a.trashed_at IS NULL AND a.purged_at IS NULL AND f.state='ready' AND f.etag=?5 AND f.purged_at IS NULL))`,
              )
                .bind(scoreId, version, scope.membershipId, row.id, row.etag)
                .first();
              if (!ok) throw new SourceDenied();
            },
            row.file_name,
            input.data.protocol === 2,
            supportsCatalog,
            supportsCatalog && c.req.header("X-Assistant-Feedback") === "1",
          );
          // Deployed v2 readers only decode two complete, numbered measures.
          if (input.data.protocol === 2 && result.info.source === "xml") {
            const bars = result.info.bars
              .filter(
                (b) => b.meter && b.fifths !== null && b.notes.length <= 48 && !b.number.startsWith("#"),
              )
              .slice(0, 2);
            result.info = bars.length ? { source: "xml", bars } : { source: "materials" };
            if (!bars.length) result.answer.basis = "insufficient";
            result.answer.blocks = validateWidgets(result.answer.blocks, result.info, true);
          }
          return c.json({ ...result, quota, used: reading.used });
        }
        // An opaque provider item must never carry information across a permission boundary.
        const seal = (item: Checkpoint["item"]) =>
          JSON.stringify([
            scope,
            config.model,
            row.etag,
            materials.map(({ id, kind, revision }) => [id, kind, revision]),
            item,
          ]);
        const namespace = "score-assistant-compaction";
        if (checkpoint) {
          const signature = decodeBase64Url(checkpoint.signature);
          if (
            !config.compact ||
            !signature ||
            !(await verifyHmac(c.env.INVITE_SECRET, namespace, seal(checkpoint.item), signature))
          )
            return c.body(null, 403);
          config.previous = checkpoint.item;
        }
        const answer = await analyze(config, question, info, image, signal, reading, history);
        const next = config.next && {
          item: config.next,
          signature: encodeBase64Url(await signHmac(c.env.INVITE_SECRET, namespace, seal(config.next))),
        };
        return c.json({
          answer,
          info,
          checkpoint: next,
          quota,
          used: reading?.used ?? [],
        });
      } catch (error) {
        if (error instanceof Error && error.message === "invalid") return c.body(null, 422);
        if (error instanceof Error && error.message === "parse") return c.body(null, 415);
        if (error instanceof PageNeeded)
          return c.json({
            call: error.call,
            quota,
            ticket: modern
              ? encodeBase64Url(await signHmac(c.env.INVITE_SECRET, "assistant-call", sealCall(error.call)))
              : undefined,
          });
        if (error instanceof SourceDenied) return c.body(null, 403);
        if (error instanceof Response) return error;
        if (config.ai && freeAllocationExhausted(error)) {
          // Refund only the refused call, never a completed tool lookup or a new day's balance.
          await reconcile(0);
          return c.json({ sharedQuota: true, quota }, 429);
        }
        const category = disconnect.signal.aborted
          ? "disconnect"
          : error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)
            ? "timeout"
            : error instanceof Error && (error.message === "componentError" || error.message === "incomplete")
              ? error.message
              : error instanceof Error && "statusCode" in error && error.statusCode === 429
                ? "limit"
                : "provider";
        if (modern)
          console.warn({ event: "assistant_failed", stage: call ? "page_resume" : "question", category });
        return c.json({ quota, category }, 502);
      } finally {
        await c.env.DB.prepare("DELETE FROM rate_limits WHERE key=? AND window_expires_at=?")
          .bind(lock, expires)
          .run();
      }
    };
    if (!streaming) return run();
    if (modern) {
      const stream = createUIMessageStream({
        execute: async ({ writer }) => {
          const id = "answer";
          writer.write({ type: "text-start", id });
          config.delta = (delta) => writer.write({ type: "text-delta", id, delta });
          if (quality) {
            const report = (type: "data-quality" | "data-quality-step", data: unknown) => {
              try {
                writer.write({ type, data });
              } catch {
                /* disconnected */
              }
            };
            config.trace = (data) => report("data-quality", data);
            config.step = (data) => report("data-quality-step", data);
          }
          const task = run();
          c.executionCtx.waitUntil(task.then(() => {}));
          const res = await task;
          writer.write({ type: "text-end", id });
          writer.write({
            type: "data-result",
            data: { status: res.status, data: await res.json().catch(() => null) },
          });
        },
      });
      return createUIMessageStreamResponse({
        stream,
        headers: { "Cache-Control": "private, no-store, no-transform" },
      });
    }
    // Send a terminal event only after the account lease has been released.
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        function send(event: string, data: unknown) {
          if (!disconnect.signal.aborted)
            controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        }
        config.delta = (text) => send("delta", text);
        const task = run()
          .then(async (response) => {
            send("result", { status: response.status, data: await response.json().catch(() => null) });
          })
          .catch(() => send("result", { status: 502 }))
          .finally(() => {
            if (!disconnect.signal.aborted) controller.close();
          });
        c.executionCtx.waitUntil(task);
      },
      cancel() {
        disconnect.abort();
      },
    });
    return c.body(body, 200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "private, no-store, no-transform",
    });
  },
);

// Only small baseline/progressive JPEGs. Treat the client crop as untrusted visual evidence.
function validCrop(url: string) {
  try {
    const bytes = atob(url.slice(23));
    if (!bytes.endsWith("\xff\xd9")) return false;
    const word = (i: number) => bytes.charCodeAt(i) * 256 + bytes.charCodeAt(i + 1);
    for (let i = 2; i + 9 < bytes.length && bytes.charCodeAt(i) === 255;) {
      const marker = bytes.charCodeAt(i + 1),
        size = word(i + 2);
      if (size < 2 || i + 2 + size > bytes.length) return false;
      if (marker === 192 || marker === 194) return word(i + 5) <= 1280 && word(i + 7) <= 1280;
      i += 2 + size;
    }
  } catch {
    return false;
  }
  return false;
}
