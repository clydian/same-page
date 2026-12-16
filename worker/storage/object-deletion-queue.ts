export function discardUnpublishedObject(db: D1Database, objectKey: string, platformBytes: number, ...removeReservations: D1PreparedStatement[]) {
  // An in-flight cleanup may have deleted the object before a late upload.
  // Give the retry a new ID so that cleanup cannot acknowledge it.
  const retry = db.prepare(`INSERT INTO score_object_deletions (id, object_key, platform_bytes) VALUES (?, ?, ?)
    ON CONFLICT(object_key) DO UPDATE SET id = excluded.id, platform_bytes = MAX(platform_bytes, excluded.platform_bytes)`)
    .bind(crypto.randomUUID(), objectKey, platformBytes);
  return db.batch([retry, ...removeReservations]);
}

export async function drainObjectDeletionQueue(db: D1Database, bucket: R2Bucket) {
  const queued = await db.prepare(
    "SELECT id, object_key FROM score_object_deletions ORDER BY created_at LIMIT 100",
  ).all<{ id: string; object_key: string }>();
  const deletionErrors: unknown[] = [];
  const deletedIds: string[] = [];
  try {
    for (const item of queued.results) {
      const referenced = await db.prepare(`SELECT object_key FROM score_versions WHERE object_key = ?1
        UNION ALL SELECT object_key FROM score_attachment_files WHERE object_key = ?1
        UNION ALL SELECT object_key FROM sight_singing_score_snapshots WHERE object_key = ?1
        UNION ALL SELECT object_key FROM drive_materials WHERE object_key = ?1 LIMIT 1`).bind(item.object_key).first();
      if (referenced) {
        // Retiring a live reference can reuse this ID. Acknowledge it here.
        await db.prepare("DELETE FROM score_object_deletions WHERE id = ?").bind(item.id).run();
        continue;
      }
      try {
        await bucket.delete(item.object_key);
      } catch (error) {
        deletionErrors.push(error);
        continue;
      }
      deletedIds.push(item.id);
    }
  } finally {
    // Commit completed deletions even if a later reference check fails. Match
    // the selected IDs so a late upload's new queue entry survives.
    if (deletedIds.length > 0) {
      await db.prepare("DELETE FROM score_object_deletions WHERE id IN (SELECT value FROM json_each(?))")
        .bind(JSON.stringify(deletedIds)).run();
    }
  }
  // Keep failed rows for retry and report the incomplete run to the scheduler.
  if (deletionErrors.length > 0) throw deletionErrors[0];
}
