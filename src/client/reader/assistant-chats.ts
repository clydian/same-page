import Dexie, { type Table } from "dexie";
import {
  appendTurn,
  type History,
  type Answer,
  type AssistantModel,
  type Bars,
} from "../../shared/score-assistant";

export type Turn = {
  id?: string;
  page: number;
  // The original image lives only in this reader. Never fall back to the composer's next image.
  attached?: boolean;
  image?: string;
  notationId?: string;
  scorePage?: number;
  scoreIssue?: "parse" | "invalid";
  question: string;
  answer?: Answer;
  excerpts?: Record<string, Bars>;
  partial?: string;
  failed?:
    | "stopped"
    | "busy"
    | "sharedQuota"
    | "insufficientPoints"
    | "limit"
    | "error"
    | "invalid"
    | "off"
    | "timeout"
    | "componentError"
    | "incomplete"
    | "offline"
    | "parse";
  bars: Bars | null;
  used: string[];
};
export type Chat = {
  id: string;
  model: AssistantModel;
  proof: string;
  turns: Turn[];
  draft: string;
  notationId?: string;
  clip?: string;
  temporary?: boolean;
};

export function planTurn(
  turns: Turn[],
  draft: { page: number; question: string; image?: string; notationId?: string },
  previous?: Turn,
) {
  const { page, question, image, notationId } = previous ?? draft;
  if (previous?.attached && !image) return;
  const turn: Turn = {
    id: previous?.id ?? crypto.randomUUID(),
    page,
    question,
    image,
    attached: !!image,
    notationId: image ? undefined : notationId,
    used: [],
    bars: null,
  };
  const history: History = (previous ? turns.slice(0, turns.indexOf(previous)) : turns).reduce<History>(
    (items, t) => {
      if (!t.answer) return items;
      // Record only the accepted types, never form values or a claim that they mounted.
      const accepted = new Set([
        ...t.answer.blocks.flatMap((b) => ("text" in b ? [] : [b.type])),
        ...(t.answer.surfaces ?? []).flatMap((s) => s.components.map((c) => c.component)),
      ]);
      const evidence = [
        "asked on PDF page " + t.page,
        t.scorePage && "viewed PDF page " + t.scorePage,
        t.failed && "partial answer",
        accepted.size && "accepted UI " + [...accepted].join(","),
        t.bars && "MusicXML " + t.bars.map((bar) => bar.number).join(","),
        t.attached && "user image",
      ]
        .filter(Boolean)
        .join("; ");
      return appendTurn(items, "[" + evidence + "] " + t.question, t.answer);
    },
    [],
  );
  return { turn, history: history.length ? history : undefined };
}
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
      chat.notationId = undefined;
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
      // Keep the entire image conversation in memory, including subsequent references to it.
      if (chat.temporary || chat.turns.some((t) => t.attached || t.image)) return Promise.resolve();
      const record: Chat = {
        id: chat.id,
        model: chat.model,
        proof: chat.proof,
        turns: chat.turns,
        draft: chat.clip ? "" : chat.draft,
        notationId: chat.notationId,
      };
      return enqueue(async () => {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const data = await crypto.subtle.encrypt(
          { name: "AES-GCM", iv },
          key,
          new TextEncoder().encode(JSON.stringify(record)),
        );
        await table.put({ scope, id: chat.id, updated: Date.now(), iv, data });
      });
    },
    remove(id: string) {
      return enqueue(() => table.delete(id));
    },
  };
}
