import { stepEvent, toolEvent, type QualityRecord } from "../../shared/assistant-quality";
import { DefaultChatTransport, type UIMessage } from "ai";
import type { PDFDocumentProxy } from "pdfjs-dist";
import {
  pointBalance,
  reply,
  selection,
  sourceCall,
  type AssistantModel,
  type Choice,
  type History,
} from "../../shared/score-assistant";
import { readBody } from "../../shared/read-transport";
import { diagnosticRead, diagnosticWrite } from "../diagnostics/diagnostics";
import { loadPdfDocument } from "./pdf-document";
import type { Turn } from "./assistant-chats";
import type { Access } from "./assistant-access";

export type Source = {
  pdf: PDFDocumentProxy;
  page: number;
  version: string;
  path: string;
};

export class ContextChanged extends Error {}

export class QuotaError extends Error {
  constructor(
    readonly quota: typeof pointBalance._output | undefined,
    readonly reason:
      | "sharedQuota"
      | "insufficientPoints"
      | "busy"
      | "error"
      | "timeout"
      | "incomplete"
      | "componentError"
      | "limit",
  ) {
    super(reason);
  }
}
// Keep the reader's HTTP status handling, use the standard SDK UI stream decoder.
class ReaderTransport extends DefaultChatTransport<UIMessage> {
  decode(body: ReadableStream<Uint8Array>) {
    return this.processResponseStream(body);
  }
}
const transport = new ReaderTransport();

export async function request(
  { path, version, page }: Source,
  signal: AbortSignal,
  payload = {},
  delta?: (text: string) => void,
  quality?: QualityRecord,
) {
  const trace: QualityRecord["requests"][number] | undefined = quality
    ? {
        stage: !delta
          ? "probe"
          : quality.requests.some((r) => r.stage === "question")
            ? "resume"
            : "question",
        tools: [],
      }
    : undefined;
  const started = performance.now();
  if (trace) quality?.requests.push(trace);
  const response = await diagnosticWrite(path + "/assistant", {
    method: "POST",
    signal,
    cache: "no-store",
    redirect: "error",
    headers: {
      Accept: "text/event-stream",
      "Content-Type": "application/json",
      "X-Same-Page-Attachments": "2",
      "X-Assistant-Feedback": "1",
    },
    body: JSON.stringify(
      selection.parse({
        protocol: 3,
        catalog: 1,
        version,
        page,
        notationId: null,
        quality: !delta || trace ? true : undefined,
        ...payload,
      }),
    ),
  });
  let status = response.status;
  if (trace) {
    trace.id = response.headers.get("X-Same-Page-Request-Id") ?? undefined;
    trace.serverBuild = response.headers.get("X-Same-Page-Build") ?? undefined;
    trace.status = status;
  }
  let data;
  if (response.body && response.headers.get("Content-Type")?.startsWith("text/event-stream")) {
    const reader = transport.decode(response.body).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        signal.throwIfAborted();
        if (done) throw Error("incomplete");
        if (trace && value.type === "data-quality-step") {
          const step = stepEvent.safeParse(value.data);
          if (step.success && (trace.steps?.length ?? 0) < 6) (trace.steps ??= []).push(step.data);
        }
        if (trace && value.type === "data-quality" && trace.tools.length < 16) {
          const event = toolEvent.safeParse(value.data);
          if (event.success) trace.tools.push(event.data);
        }
        if (value.type === "text-delta") delta?.(value.delta);
        if (value.type === "error") throw Error("provider");
        if (value.type === "data-result") {
          const item = value.data as { status: number; data: unknown };
          status = item.status;
          data = item.data;
          break;
        }
      }
    } catch (error) {
      void reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
  } else data = await response.json().catch(() => null);
  signal.throwIfAborted();
  if (trace) {
    trace.status = status;
    trace.elapsedMs = Math.round(performance.now() - started);
    if (
      ["timeout", "provider", "limit", "incomplete", "disconnect", "contextChanged", "disabled"].includes(
        data?.category,
      )
    )
      trace.category = data.category;
  }
  if (status !== 200) {
    if (status === 429 || status === 502) {
      const quota = pointBalance.safeParse(data?.quota);
      if (data?.category === "componentError") throw new QuotaError(quota.data, "componentError");
      if (data?.category === "timeout" || data?.category === "incomplete" || data?.category === "limit")
        throw new QuotaError(quota.data, data.category);
      if (data?.busy) throw new QuotaError(quota.data, "busy");
      if (data?.sharedQuota === true) throw new QuotaError(quota.data, "sharedQuota");
      if (quota.success) throw new QuotaError(quota.data, status === 429 ? "insufficientPoints" : "error");
    }
    if (status === 403 && data?.category === "contextChanged") throw new ContextChanged();
    if (status === 415) throw Error("parse");
    throw Error(
      status === 503 && data?.category === "disabled"
        ? "off"
        : status === 422
          ? "invalid"
          : [401, 403, 404, 409].includes(status)
            ? "denied"
            : [413, 429].includes(status)
              ? "limit"
              : "error",
    );
  }
  return data;
}

async function pageImage(pdf: PDFDocumentProxy, page: number, signal: AbortSignal) {
  const sheet = await pdf.getPage(page);
  signal.throwIfAborted();
  const unit = sheet.getViewport({ scale: 1 });
  const viewport = sheet.getViewport({
    scale: Math.min(1280 / unit.width, 1280 / unit.height),
  });
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const task = sheet.render({
    canvas,
    viewport,
    annotationMode: 0,
  });
  signal.addEventListener("abort", () => task.cancel(), { once: true });
  await task.promise;
  return jpeg(canvas);
}

export function jpeg(canvas: HTMLCanvasElement) {
  for (const quality of [0.86, 0.65, 0.45]) {
    const image = canvas.toDataURL("image/jpeg", quality);
    if (image.length <= 600000 && image.startsWith("data:image/jpeg;base64,")) return image;
  }
  throw Error("limit");
}

export function failure(error: unknown) {
  const code = error instanceof Error ? error.message : "";
  return code === "limit" || code === "denied" || code === "off" || code === "invalid" ? code : "error";
}

async function attachmentImage(path: string, attachment: Choice, page: number, signal: AbortSignal) {
  const task = loadPdfDocument(async (signal) => {
    const { response, body } = await diagnosticRead(
      path + "/attachments/" + encodeURIComponent(attachment.id) + "/file?revision=" + attachment.revision,
      { signal, redirect: "error", cache: "no-store" },
      readBody,
    );
    if (!response.ok || !body || response.headers.get("X-Attachment-Revision") !== String(attachment.revision))
      throw Error("denied");
    return body.buffer;
  });
  signal.addEventListener("abort", () => void task.destroy(), { once: true });
  try {
    const { document } = await task.promise;
    return await pageImage(document, page, signal);
  } finally {
    await task.destroy();
  }
}

// Keep every continuation tied to the original page, PDF, model and question.
export async function answerTurn(
  target: Source,
  access: Access,
  model: AssistantModel,
  turn: Turn,
  history: History | undefined,
  signal: AbortSignal,
  onDelta: (text: string) => void,
  balance: (quota: typeof pointBalance._output | undefined) => void,
  quality?: QualityRecord,
) {
  const { version, pdf, path } = target;
  const materials: Choice[] = access.materials.map(({ id, kind, revision }) => ({
    id,
    kind,
    revision,
  }));
  if (quality) {
    quality.materials = materials.length;
    quality.notation = access.source === "xml" || !!turn.notationId;
  }
  const payload = {
    context: access.context,
    notationId: turn.notationId ?? null,
    history,
    region: turn.attached ? (true as const) : undefined,
    model,
    image: turn.image,
    materials,
    question: turn.question,
  };
  if (!selection.safeParse({ version, page: turn.page, ...payload }).success) throw Error("invalid");
  let ticket: string | undefined;
  const send = (call?: typeof sourceCall._output) =>
    request(target, signal, { ...payload, call, ticket }, onDelta, quality);
  let data = await send();
  let attachmentPage: number | null = null;
  signal.throwIfAborted();
  if (data?.call) {
    balance(pointBalance.optional().parse(data.quota));
    const call = sourceCall.parse(data.call);
    ticket = data.ticket;
    if (!ticket) throw Error("denied");
    if (call.scorePage) {
      if (turn.attached || call.scorePage > pdf.numPages || call.pdfPage) throw Error("denied");
      payload.image = await pageImage(pdf, call.scorePage, signal);
    } else {
      const pdfs = call.refs.map((ref) => materials[ref - 1]).filter((m) => m?.kind === "pdf");
      if (!call.pdfPage || pdfs.length !== 1) throw Error("denied");
      attachmentPage = call.pdfPage;
      const file = pdfs[0];
      file.page = attachmentPage;
      file.image = await attachmentImage(path, file, attachmentPage, signal);
      if (file.image.length + (payload.image?.length ?? 0) > 600000) throw Error("limit");
    }
    data = await send(call);
  }
  const { info, answer, used, quota, componentError, scorePage, scoreIssue } = reply.parse(data);
  signal.throwIfAborted();
  if (
    info.source === "xml"
      ? turn.attached ||
        (access.source !== "xml" && !access.notationFiles?.some((file) => file.id === turn.notationId))
      : info.source === "pdf" && !payload.image
  )
    throw Error("denied");
  balance(quota);
  return { info, answer, used, componentError, scorePage, scoreIssue, attachmentPage };
}
