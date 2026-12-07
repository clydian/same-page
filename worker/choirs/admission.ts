import type { GuestAdmissionRequest } from "../../src/shared/choirs";
import type { GuestSession } from "../security/guest-session";
import { hashJoinCode } from "../security/join-code";

export type ChoirEntry = {
  id: string;
  name: string;
  guestAdmissionMode: "invite" | "open";
  guestSessionVersion: number;
  isPreviewEntry: number;
};

const selectEntry = `SELECT id, name, guest_admission_mode AS guestAdmissionMode,
  guest_session_version AS guestSessionVersion, is_preview_entry AS isPreviewEntry
  FROM choirs WHERE purged_at IS NULL`;

export function readOpenChoir(db: D1Database, choirId: string) {
  return db.prepare(`${selectEntry} AND id = ? AND guest_admission_mode = 'open'`).bind(choirId).first<ChoirEntry>();
}

export function readPreviewChoir(db: D1Database) {
  return db.prepare(`${selectEntry} AND is_preview_entry = 1 AND guest_admission_mode = 'open'`).first<ChoirEntry>();
}

export function readGuestChoir(db: D1Database, session: Pick<GuestSession, "choirId" | "guestSessionVersion">) {
  return db.prepare(`${selectEntry} AND id = ? AND guest_session_version = ?`)
    .bind(session.choirId, session.guestSessionVersion).first<ChoirEntry>();
}

export async function findAdmissibleChoir({ db, inviteSecret, request }: {
  db: D1Database;
  inviteSecret: string;
  request: GuestAdmissionRequest;
}) {
  if (request.admission === "open") return readOpenChoir(db, request.choirId);
  const joinCodeHash = await hashJoinCode(request.joinCode, inviteSecret);
  return db.prepare(`${selectEntry} AND join_code_hash = ? AND guest_admission_mode = 'invite'`)
    .bind(joinCodeHash).first<ChoirEntry>();
}
