import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { loadLocale } from "../../i18n/catalogs";
import { AppLocaleContext } from "../../i18n/context";
import type { AnnotationLayerSummary } from "../../shared/annotations";
import { guestNoteLayer } from "../annotations/guest-notes";
import { ExportDialog } from "./export-dialog";
import { authenticatedLocalOwnerKey, createLocalWorkspace, LocalWorkspaceOwnerChangedError } from "../platform/local-workspace";

const io = vi.hoisted(() => ({ access: vi.fn(), read: vi.fn(), prepare: vi.fn(), generate: vi.fn() }));
vi.mock("../annotations/annotation-state", () => ({ readAnnotationLayers: async () => (await io.read()).layers }));
vi.mock("./prepare-export", () => ({ prepareExport: io.prepare, assertExportAccess: io.access }));
vi.mock("./export-score", async importOriginal => ({
  ...await importOriginal<typeof import("./export-score")>(),
  exportScore: io.generate,
  prepareExportLayers: async () => ({ layers: (await io.read()).layers, ready: new Set() }),
}));
const score = { id: "score", choirId: "drive", fileName: "score.pdf", updatedAt: 1,
  currentVersion: { id: "v1", versionNumber: 1, sizeBytes: 3, sha256: "hash", etag: "etag", pageCount: 1, createdAt: 1 } };
const workspace = createLocalWorkspace(authenticatedLocalOwnerKey("reader"), "drive", "score");
const state = { layers: [], annotations: [] };

beforeEach(() => {
  vi.resetAllMocks();
  io.prepare.mockReturnValue({ promise: Promise.resolve({ source: {}, layers: [] }), destroy: vi.fn() });
  io.generate.mockResolvedValue({ blob: new Blob(["pdf"], { type: "application/pdf" }), layers: [] });
});

it("allows closing while native share is pending without submitting it again", async () => {
  const onClose = vi.fn();
  const share = vi.fn(() => new Promise<void>(() => {}));
  vi.stubGlobal("navigator", { ...navigator, canShare: () => true, share });
  try {
    render(<ExportDialog workspace={workspace} score={score} authenticatedUserId="reader" onClose={onClose} />);
    fireEvent.click(await screen.findByRole("button", { name: "分享 PDF" }));
    fireEvent.click(await screen.findByRole("button", { name: "停止等待" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(share).toHaveBeenCalledOnce();
  } finally { vi.unstubAllGlobals(); }
});

it("shows a failed local read and retries it without reopening or generating twice", async () => {
  io.access.mockRejectedValueOnce(new Error("IndexedDB read failed")).mockResolvedValue(state);
  render(<ExportDialog workspace={workspace} score={score} authenticatedUserId="reader" onClose={() => {}} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("无法读取本机笔记");
  expect(io.generate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "重试读取" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "下载 PDF" })).toBeEnabled());
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(io.generate).toHaveBeenCalledOnce();
  expect(io.prepare).toHaveBeenCalledOnce();
});

it("uses the primary action to retry a failed PDF preparation", async () => {
  io.read.mockResolvedValue(state);
  io.prepare.mockReturnValueOnce({ promise: Promise.reject(new Error("PDF read failed")), destroy: vi.fn() });
  render(<ExportDialog workspace={workspace} score={score} authenticatedUserId="reader" onClose={() => {}} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("无法准备 PDF");
  const retry = screen.getByRole("button", { name: "重试" });
  expect(retry).toHaveClass("primary-button");
  expect(screen.queryByRole("button", { name: "分享 PDF" })).not.toBeInTheDocument();
  fireEvent.click(retry);
  await waitFor(() => expect(screen.getByRole("button", { name: "下载 PDF" })).toBeEnabled());
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(io.prepare).toHaveBeenCalledTimes(2);
});

it("explains an invalidated owner instead of showing indefinite preparation", async () => {
  io.access.mockRejectedValue(new LocalWorkspaceOwnerChangedError());
  render(<ExportDialog workspace={workspace} score={score} authenticatedUserId="reader" onClose={() => {}} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("登录状态已变化");
  expect(screen.queryByRole("button", { name: "分享 PDF" })).not.toBeInTheDocument();
  expect(io.generate).not.toHaveBeenCalled();
});

it("retires the old target immediately when the PDF version changes", async () => {
  io.read.mockResolvedValue(state);
  const { rerender } = render(<ExportDialog workspace={workspace} score={score} authenticatedUserId="reader" onClose={() => {}} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "下载 PDF" })).toBeEnabled());
  io.prepare.mockReturnValueOnce({ promise: new Promise(() => {}), destroy: vi.fn() });
  rerender(<ExportDialog workspace={workspace} score={{ ...score, currentVersion: { ...score.currentVersion, id: "v2" } }} authenticatedUserId="reader" onClose={() => {}} />);
  expect(screen.queryByRole("button", { name: "下载 PDF" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "正在准备…" })).toBeDisabled();
});

it("localizes the preview layer label and preserves user-entered layer names", async () => {
  await loadLocale("en");
  const previewLayer = guestNoteLayer();
  io.read.mockResolvedValue({ ...state, layers: [previewLayer, { ...previewLayer, id: "custom-layer" }] });
  render(<AppLocaleContext.Provider value={{ locale: "en", setLocale: () => undefined, requestedLocale: null, loadFailed: false }}>
    <ExportDialog workspace={workspace} score={score} authenticatedUserId="reader" onClose={() => {}} />
  </AppLocaleContext.Provider>);
  fireEvent.click(await screen.findByRole("radio", { name: "Include notes" }));
  expect(await screen.findByRole("checkbox", { name: "Local preview notes" })).not.toBeChecked();
  expect(screen.getByRole("checkbox", { name: previewLayer.name })).toBeInTheDocument();
});

it("keeps read-only shared layers and member shares in their respective export groups", async () => {
  const personal = { ...guestNoteLayer(), id: "personal", name: "我的笔记" };
  const memberShare = { ...personal, id: "member-share", name: "声部长的笔记", canEdit: false, sharing: true };
  const shared: AnnotationLayerSummary = { ...personal, id: "shared", kind: "shared", sharedSlot: "E", name: "Ensemble", canEdit: false };
  io.read.mockResolvedValue({ ...state, layers: [memberShare, personal, shared] });
  render(<ExportDialog workspace={workspace} score={score} authenticatedUserId="reader" onClose={() => {}} />);

  fireEvent.click(await screen.findByRole("radio", { name: "包含笔记" }));
  expect(within(await screen.findByRole("group", { name: "共享层" })).getByRole("checkbox", { name: "Ensemble" })).toBeEnabled();
  expect(within(screen.getByRole("group", { name: "我的个人层" })).getByRole("checkbox", { name: "我的笔记" })).not.toBeChecked();
  expect(within(screen.getByRole("group", { name: "成员分享" })).getByRole("checkbox", { name: "声部长的笔记" })).not.toBeChecked();
});
