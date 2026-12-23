import Dexie, { type Table } from "dexie";
import type { Answer, AssistantModel, Bars } from "../../shared/score-assistant";

export type Turn = {
  page: number;
  scorePage?: number;
  scoreIssue?: "parse" | "invalid";
  question: string;
  answer?: Answer;
  partial?: string;
  failed?:
    | "busy"
    | "sharedQuota"
    | "insufficientPoints"
    | "limit"
    | "error"
    | "invalid"
    | "off"
    | "timeout"
    | "incomplete"
    | "offline"
    | "parse";
  bars: Bars | null;
  used: string[];
};
export type Chat = { id: string; model: AssistantModel; proof: string; turns: Turn[]; draft: string };
type Entry = { id: string; scope: string; updated: number; iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };
const db = new Dexie("same-page-assistant");
db.version(1).stores({ chats: "id,scope" });
const table: Table<Entry, string> = db.table("chats");
let writes = Promise.resolve();

// A fresh, authorized probe supplies the per-member, per-score-version key.
// Neither it, provider checkpoints nor uploaded images are in the serialized chat.
export async function openChats(secret: string, proof: string, models: AssistantModel[]) {
  const bytes = Uint8Array.from(atob(secret.replaceAll("-", "+").replaceAll("_", "/") + "="), (c) =>
    c.charCodeAt(0),
  );
  const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
  const scope = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))).join(".");
  await writes;
  const rows = await table.where({ scope }).sortBy("updated");
  const chats: Chat[] = [];
  for (const row of rows.reverse()) {
    const decoded = await crypto.subtle.decrypt({ name: "AES-GCM", iv: row.iv }, key, row.data);
    const chat: Chat = JSON.parse(new TextDecoder().decode(decoded));
    if (chat.id !== row.id) throw Error("chat");
    if (!models.includes(chat.model)) continue;
    if (chat.proof !== proof) {
      // Later answers can quote earlier turns. Never restore a stale source chain.
      if (chat.turns.some((t) => t.used.length || t.bars || !t.answer)) continue;
      chat.proof = proof;
    }
    chats.push(chat);
  }
  function enqueue(write: () => Promise<void>) {
    const result = writes.then(write);
    writes = result.catch(() => {});
    return result;
  }
  return {
    chats,
    save(chat: Chat) {
      return enqueue(async () => {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const data = await crypto.subtle.encrypt(
          { name: "AES-GCM", iv },
          key,
          new TextEncoder().encode(JSON.stringify(chat)),
        );
        await table.put({ scope, id: chat.id, updated: Date.now(), iv, data });
      });
    },
    remove(id: string) {
      return enqueue(() => table.delete(id));
    },
  };
}
