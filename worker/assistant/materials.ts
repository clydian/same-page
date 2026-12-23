import type { Env } from "../env";
import type { Choice, Material } from "../../src/shared/score-assistant";

export type Scope = {
  choirId: string;
  scoreId: string;
  version: string;
  page: number;
  user: string;
  membershipId: string;
};
type Row = Material & { objectKey: string | null; etag: string | null };
export class SourceDenied extends Error {}

// A narrower subset of the reader's layers. Never include other members' personal layers,
// even if published. Listing cannot bootstrap a layer or change subscriptions.
export async function catalog(env: Env, scope: Scope) {
  const { choirId, scoreId, user, membershipId, version, page } = scope;
  const { results } = await env.DB.prepare(
    `WITH current AS (
    SELECT s.id,s.choir_id FROM scores s
    JOIN choirs c ON c.id=s.choir_id AND c.purged_at IS NULL
    JOIN memberships m ON m.choir_id=c.id AND m.id=?1 AND m.user_id=?2 AND m.status='active'
    JOIN score_versions v ON v.id=s.current_version_id AND v.score_id=s.id AND v.choir_id=c.id
    WHERE c.id=?3 AND s.id=?4 AND v.id=?5 AND v.state='ready' AND s.trashed_at IS NULL AND s.purged_at IS NULL
  )
  SELECT l.id,l.kind,l.revision,coalesce(g.name,l.name) AS name,NULL AS objectKey,NULL AS etag
    FROM current s JOIN annotation_layers l ON l.choir_id=s.choir_id AND l.score_id=s.id
    LEFT JOIN choir_shared_layer_settings g ON g.choir_id=l.choir_id AND g.slot=l.default_slot
    WHERE l.deleted_at IS NULL AND ((l.kind='personal' AND l.owner_user_id=?2)
      OR (l.kind='shared' AND g.active=1 AND g.deleted_at IS NULL))
      AND EXISTS (SELECT 1 FROM annotation_objects o WHERE o.layer_id=l.id AND o.choir_id=?3 AND o.score_id=?4
        AND o.deleted=0 AND json_extract(o.payload_json,'$.pageNumber')=?6 AND json_extract(o.payload_json,'$.kind')='text')
  UNION ALL
  SELECT a.id,a.kind,a.revision,a.name,f.object_key,f.etag FROM current s
    JOIN score_attachments a ON a.choir_id=s.choir_id AND a.score_id=s.id
    JOIN score_attachment_files f ON f.id=a.current_file_id AND f.attachment_id=a.id AND f.choir_id=a.choir_id
    WHERE a.kind IN ('pdf','markdown') AND a.trashed_at IS NULL AND a.purged_at IS NULL
      AND f.state='ready' AND f.purged_at IS NULL
  ORDER BY kind,name LIMIT 100`,
  )
    .bind(membershipId, user, choirId, scoreId, version, page)
    .all<Row>();
  return results;
}

export function authorize(rows: Row[], choices: Choice[]) {
  return choices.map((c) => {
    const match = rows.find((r) => r.id === c.id && r.revision === c.revision && r.kind === c.kind);
    if (!match) throw new SourceDenied();
    return match;
  });
}

export async function readMaterials(env: Env, scope: Scope, choices: Choice[], indices: number[]) {
  const rows = authorize(await catalog(env, scope), choices);
  const output = [];
  for (const i of indices) {
    const row = rows[i];
    const source = { ref: i + 1, kind: row.kind };
    if (row.kind === "pdf") {
      output.push(
        {
          type: "input_text",
          text: JSON.stringify({ ...source, page: choices[i].page, visualEstimateOnly: true }),
        },
        { type: "input_image", image_url: choices[i].image, detail: "high" },
      );
      continue;
    }
    let data;
    if (row.kind === "markdown") {
      if (!row.objectKey || !row.etag) throw new SourceDenied();
      const file = await env.SCORES_BUCKET.get(row.objectKey, { range: { offset: 0, length: 8000 } });
      if (!file || ![file.etag, file.httpEtag].includes(row.etag)) throw new SourceDenied();
      const text = await file.text();
      data = { text: text.slice(0, 3000), truncated: file.size > 8000 || text.length > 3000 };
    } else {
      const { results } = await env.DB.prepare(
        `SELECT json_extract(payload_json,'$.text') AS text,
        json_extract(payload_json,'$.x') AS x, json_extract(payload_json,'$.y') AS y
        FROM annotation_objects WHERE choir_id=? AND score_id=? AND layer_id=? AND deleted=0
          AND json_extract(payload_json,'$.pageNumber')=? AND json_extract(payload_json,'$.kind')='text'
        ORDER BY y,x LIMIT 21`,
      )
        .bind(scope.choirId, scope.scoreId, row.id, scope.page)
        .all<{ text: string; x: number; y: number }>();
      let remaining = 3000;
      const notes = [];
      for (const note of results) {
        if (notes.length === 20 || note.text.length > remaining) break;
        notes.push(note);
        remaining -= note.text.length;
      }
      data = { page: scope.page, notes, truncated: notes.length < results.length };
    }
    output.push({ type: "input_text", text: JSON.stringify({ ...source, ...data }) });
  }
  return output;
}

// Validate old turns across pages without giving the model a cross-page notes tool.
// Layer revision alone does not change when an annotation is edited.
export async function materialVersions(env: Env, scope: Scope) {
  const { results } = await env.DB.prepare(
    `
 SELECT l.id,l.revision,COUNT(*) AS n,SUM(o.version) AS versions,MAX(o.updated_at) AS changed
 FROM annotation_layers l JOIN annotation_objects o ON o.layer_id=l.id AND o.score_id=l.score_id AND o.choir_id=l.choir_id
 LEFT JOIN choir_shared_layer_settings g ON g.choir_id=l.choir_id AND g.slot=l.default_slot
 WHERE l.choir_id=?1 AND l.score_id=?2 AND l.deleted_at IS NULL AND o.deleted=0
 AND ((l.kind='personal' AND l.owner_user_id=?3) OR (l.kind='shared' AND g.active=1 AND g.deleted_at IS NULL))
 AND json_extract(o.payload_json,'$.kind')='text' GROUP BY l.id
 UNION ALL
 SELECT id,revision,0,0,updated_at FROM score_attachments WHERE choir_id=?1 AND score_id=?2 AND kind IN ('pdf','markdown') AND trashed_at IS NULL AND purged_at IS NULL
 ORDER BY 1`,
  )
    .bind(scope.choirId, scope.scoreId, scope.user)
    .all();
  return results;
}
