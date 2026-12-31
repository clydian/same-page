import { Hono } from "hono";
import { z } from "zod";
import { marks, presets, replies, type Participant, type Schedule, type Resource, type Person } from "../../src/shared/events";
import { resolveContextPrincipal } from "../auth/context-principal";
import type { AppEnvironment } from "../env";
import { limitDriveMutation } from "../security/drive-rate-limit";

export const eventRoutes = new Hono<AppEnvironment>();
const root = "/choirs/:choirId/events";
const id = z.string().min(1).max(255);
const revision = z.int().nonnegative();
const change = z.object({ id, revision });
const slot = z
  .object({ starts: z.int(), ends: z.int() })
  .refine((v) => v.starts > 0 && v.ends > v.starts && v.ends < 8640000000000000);
const details = z.object({
  title: z.string().trim().min(1).max(140),
  preset: z.enum(presets).optional(),
  category: z.string().trim().min(1).max(48),
  place: z.string().max(200),
  note: z.string().max(3000),
  zone: z
    .string()
    .max(80)
    .refine((zone) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: zone });
        return true;
      } catch {
        return false;
      }
    }),
  rsvp: z.boolean(),
  attendance: z.boolean(),
  invite: z.array(id).min(1).max(2000).nullable(),
  resources: z.array(z.uuid()).max(40),
});
const request = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), series: z.uuid(), details, slots: z.array(slot).min(1).max(53) }),
  change.extend({ action: z.literal("edit"), details, slot, future: z.boolean() }),
  change.extend({ action: z.literal("cancel"), future: z.boolean() }),
  change.extend({ action: z.literal("reply"), reply: z.enum(replies).nullable() }),
  change.extend({
    action: z.literal("mark"),
    member: id,
    actor: id,
    op: z.uuid(),
    mark: z.enum(marks).nullable(),
    version: revision,
  }),
  change.extend({ action: z.literal("complete") }),
]);
// Keep authorization in each read and the final write statement. No guest or
// preview fallback. The extra owner header fences session changes across tabs.
const auth = `WITH actor AS MATERIALIZED (
 SELECT m.id,m.choir_id,(is_owner OR coalesce(manage_events,0)) AS edit,
 (is_owner OR coalesce(manage_attendance,0)) AS take
 FROM membership_capabilities m LEFT JOIN event_rights ON membership_id=m.id
 JOIN choirs c ON c.id=m.choir_id WHERE m.choir_id=?1 AND m.user_id=?2 AND c.is_preview_entry=0)`;
const invited = "EXISTS(SELECT 1 FROM event_roster r WHERE r.event_id=e.id AND r.member=a.id)";
eventRoutes.get(root, async (c) => {
  const p = await resolveContextPrincipal(c);
  if (p?.kind !== "user" || p.userId !== c.req.header("X-Same-Page-Owner-User-Id")) return c.json({ error: "login" }, 401);
  const drive = c.req.param("choirId");
  const db = c.env.DB;
  const query = (sql: string) => db.prepare(auth + " " + sql).bind(drive, p.userId);
  const [actor, events, people, members, resources] = await db.batch<Record<string, unknown>>([
    query("SELECT id,edit,take FROM actor"),
    query(
      `SELECT e.id,e.series,e.starts,e.cancelled,e.completed,e.revision,CASE WHEN a.edit THEN e.details ELSE json_set(e.details,'$.invite',null) END AS details FROM drive_events e JOIN actor a USING(choir_id) WHERE a.edit OR a.take OR ${invited} ORDER BY starts`,
    ),
    query(`SELECT r.event_id,r.name,r.member,s.reply,s.mark,coalesce(s.version,0) AS version
 FROM event_roster r JOIN actor a USING(choir_id) LEFT JOIN event_records s USING(event_id,member)
 WHERE a.take OR r.member=a.id ORDER BY r.name`),
    query(
      "SELECT m.id AS member,m.display_name AS name FROM membership_capabilities m JOIN actor a USING(choir_id) WHERE a.edit ORDER BY name",
    ),
    query(`SELECT d.id,d.kind,d.name,d.parent_id AS parent,d.is_setlist AS setlist,d.score_id AS score
 FROM drive_materials d JOIN actor a USING(choir_id) WHERE d.ready=1 ORDER BY d.name`),
  ]);
  const me = actor.results[0];
  if (!me) return c.json({ error: "event_access_revoked" }, 403);
  const roster = new Map<string, Participant[]>();
  for (const row of people.results) {
    const key = String(row.event_id);
    if (!roster.has(key)) roster.set(key, []);
    roster.get(key)!.push(row as Participant);
  }
  const result: Schedule = {
    actor: String(me.id),
    edit: !!me.edit,
    take: !!me.take,
    members: members.results as Person[],
    resources: resources.results as Resource[],
    events: events.results.map((e) => ({
      ...JSON.parse(String(e.details)),
      id: e.id,
      series: e.series,
      starts: e.starts,
      completed: e.completed,
      cancelled: e.cancelled,
      revision: e.revision,
      people: roster.get(String(e.id)) ?? [],
    })),
  };
  c.header("Cache-Control", "private, no-store");
  return c.json(result);
});

eventRoutes.post(root, async (c) => {
  const p = await resolveContextPrincipal(c);
  if (p?.kind !== "user" || p.userId !== c.req.header("X-Same-Page-Owner-User-Id")) return c.json({ error: "login" }, 401);
  const limited = await limitDriveMutation(c, p.userId, "event", 600);
  if (limited) return limited;
  const parsed = request.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_event" }, 400);
  const x = parsed.data,
    db = c.env.DB,
    drive = c.req.param("choirId"),
    now = Date.now();
  const run = (sql: string, ...args: (string | number | null)[]) =>
    db
      .prepare(auth + " " + sql)
      .bind(drive, p.userId, ...args)
      .run();
  const refs = `NOT EXISTS (SELECT 1 FROM json_each(?3,'$.invite') i WHERE i.value IS NOT NULL AND NOT EXISTS
 (SELECT 1 FROM membership_capabilities m WHERE m.choir_id=?1 AND m.id=i.value))
 AND NOT EXISTS (SELECT 1 FROM json_each(?3,'$.resources') i WHERE NOT EXISTS
 (SELECT 1 FROM drive_materials d WHERE d.choir_id=?1 AND d.id=i.value AND d.ready=1))`;
  const eligible = `FROM drive_events e JOIN actor a USING(choir_id) WHERE e.id=?3 AND e.revision=?4 AND NOT e.cancelled`;
  let result;
  switch (x.action) {
    case "create": {
      const slots = x.slots.map((v, i) => ({ ...v, id: x.series + "-" + i }));
      result = await run(
        `INSERT INTO drive_events(id,choir_id,series,starts,details)
 SELECT j.value->>'$.id',?1,?4,j.value->>'$.starts',json_set(?3,'$.ends',j.value->>'$.ends')
 FROM actor a,json_each(?5) j WHERE a.edit AND ${refs} AND NOT EXISTS(SELECT 1 FROM drive_events WHERE series=?4)`,
        JSON.stringify(x.details),
        x.series,
        JSON.stringify(slots),
      );
      break;
    }
    case "edit": {
      // Shift future instances together. Never rewrite historical dates or eligibility.
      result = await run(
        `, base AS MATERIALIZED (SELECT e.* FROM drive_events e JOIN actor a USING(choir_id)
 WHERE a.edit AND e.id=?4 AND e.revision=?5 AND NOT e.cancelled AND e.starts>?6 AND ${refs})
 UPDATE drive_events AS d SET details=json_set(?3,
   '$.zone', d.details->>'$.zone',
   '$.ends', CASE WHEN ?7=0 AND ?8=(SELECT (details->>'$.ends')-starts FROM base)
     THEN d.details->>'$.ends' ELSE starts+?7+?8 END),
 starts=starts+?7,revision=revision+1
 WHERE EXISTS(SELECT 1 FROM base b WHERE d.id=b.id OR (?9 AND d.series=b.series AND d.starts>b.starts AND NOT d.cancelled))
 AND starts+?7>?6 AND d.choir_id=?1`,
        JSON.stringify(x.details),
        x.id,
        x.revision,
        now,
        x.slot.starts -
          ((await db
            .prepare("SELECT starts FROM drive_events WHERE id=? AND choir_id=?")
            .bind(x.id, drive)
            .first<number>("starts")) ?? 0),
        x.slot.ends - x.slot.starts,
        Number(x.future),
      );
      break;
    }
    case "cancel":
      result = await run(
        `, base AS MATERIALIZED (SELECT e.* ${eligible} AND a.edit)
 UPDATE drive_events AS d SET cancelled=1,revision=revision+1 WHERE EXISTS
 (SELECT 1 FROM base b WHERE d.id=b.id OR (?5 AND d.choir_id=?1 AND d.series=b.series AND d.starts>b.starts AND d.starts>?6 AND NOT d.cancelled))`,
        x.id,
        x.revision,
        Number(x.future),
        now,
      );
      break;
    case "reply":
      result = await run(
        `INSERT INTO event_records(event_id,member,reply) SELECT e.id,a.id,?5 ${eligible}
 AND ${invited} AND json_extract(e.details,'$.rsvp') AND e.starts>?6
 ON CONFLICT(event_id,member) DO UPDATE SET reply=excluded.reply`,
        x.id,
        x.revision,
        x.reply,
        now,
      );
      break;
    case "mark": {
      result = await run(
        `INSERT OR IGNORE INTO event_edits(op,event_id,actor,member,previous,mark,edited)
 SELECT ?5,e.id,a.id,?6,(SELECT mark FROM event_records WHERE event_id=e.id AND member=?6),?7,?8 ${eligible}
 AND a.take AND a.id=?10 AND json_extract(e.details,'$.attendance') AND e.starts<=?8
 AND EXISTS (SELECT 1 FROM event_roster WHERE event_id=e.id AND member=?6)
 AND coalesce((SELECT version FROM event_records WHERE event_id=e.id AND member=?6),0)=?9`,
        x.id,
        x.revision,
        x.op,
        x.member,
        x.mark,
        now,
        x.version,
        x.actor,
      );
      if (
        !result.meta.changes &&
        (await db
          .prepare(
            auth +
              ` SELECT 1 FROM event_edits j JOIN actor a ON a.id=j.actor WHERE a.take AND op=?3 AND event_id=?4 AND member=?5 AND mark IS ?6`,
          )
          .bind(drive, p.userId, x.op, x.id, x.member, x.mark)
          .first())
      )
        return c.body(null, 204);
      break;
    }
    case "complete":
      result = await run(
        `UPDATE drive_events SET completed=1,revision=revision+1 WHERE id IN
 (SELECT e.id ${eligible} AND a.take AND NOT e.completed AND e.starts<=?5 AND json_extract(e.details,'$.attendance'))`,
        x.id,
        x.revision,
        now,
      );
      break;
  }
  return result.meta.changes ? c.body(null, 204) : c.json({ error: "event_conflict" }, 409);
});
