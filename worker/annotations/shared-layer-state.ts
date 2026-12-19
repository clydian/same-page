import { RECOVERY_PERIOD_MS } from "../lifecycle/cleanup";

type ManagementRow = {
  slot: string;
  name: string;
  default_color: string;
  granted_member_count: number;
  sort_order: number;
  active: number;
  deleted_at: number | null;
  revision: number;
};

type AvailabilityRow = { revision: number; active_slots: string };

const availabilityColumns = `shared_layer_revision AS revision,
  (SELECT json_group_array(slot) FROM choir_shared_layer_settings
   WHERE choir_id = choirs.id AND active = 1 AND deleted_at IS NULL) AS active_slots`;

export async function readSharedLayerManagement(db: D1Database, choirId: string, state: "current" | "deleted") {
  const query = db.prepare(
    `SELECT settings.slot, settings.name, settings.sort_order, settings.active, settings.default_color, settings.deleted_at, settings.revision,
            COUNT(granted_members.id) AS granted_member_count
     FROM choir_shared_layer_settings AS settings
     LEFT JOIN effective_shared_layer_permissions AS grants
       ON grants.choir_id = settings.choir_id AND grants.slot = settings.slot
     LEFT JOIN memberships AS granted_members
       ON granted_members.id = grants.membership_id
      AND granted_members.choir_id = settings.choir_id
      AND granted_members.status = 'active' AND granted_members.id <> (SELECT owner_membership_id FROM choirs WHERE id = settings.choir_id)
     WHERE settings.choir_id = ? AND ((? = 'deleted' AND settings.deleted_at IS NOT NULL) OR (? = 'current' AND settings.deleted_at IS NULL))
     GROUP BY settings.slot ORDER BY settings.sort_order, settings.slot`,
  ).bind(choirId, state, state);
  // Keep drive identity and availability in the same snapshot, even for an empty list.
  const [layers, metadata] = await db.batch([
    query,
    db.prepare(`SELECT ${availabilityColumns}, id, name FROM choirs WHERE id = ?`).bind(choirId),
  ]);
  const drive = metadata.results[0] as (AvailabilityRow & { id: string; name: string }) | undefined;
  if (!drive) return null;
  return {
    drive: { id: drive.id, name: drive.name },
    ...serializeState(drive),
    layers: (layers.results as ManagementRow[]).map(row => ({
      slot: row.slot, name: row.name, defaultColor: row.default_color,
      sortOrder: row.sort_order, active: row.active === 1,
      revision: row.revision, deletedAt: row.deleted_at,
      recoverUntil: row.deleted_at === null ? null : row.deleted_at + RECOVERY_PERIOD_MS,
      grantedMemberCount: Number(row.granted_member_count),
    })),
  };
}

export async function readSharedLayerAvailability(db: D1Database, choirId: string) {
  const state = await db.prepare(`SELECT ${availabilityColumns} FROM choirs WHERE id = ?`).bind(choirId).first<AvailabilityRow>();
  return serializeState(state!);
}

function serializeState(state: AvailabilityRow) {
  return {
    sharedLayerRevision: Number(state.revision),
    activeSharedSlots: JSON.parse(String(state.active_slots)) as string[],
  };
}
