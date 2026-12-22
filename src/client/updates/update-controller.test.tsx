import { MemoryRouter } from "react-router-dom";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResourcePreparation } from "./resource-preparation";
import { UpdateDetails } from "../components/reload-prompt";
import { UpdateCheckSchedule } from "./update-check-schedule";
import { UpdateController } from "./update-controller";
import { canAcceptUpdate, holdUpdate, noteUpdateInteraction, setUpdateRoute } from "./update-safety";
import { useUpdateStatus } from "./use-update-status";

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function worker() {
  return Object.assign(new EventTarget(), { state: "installing", postMessage: vi.fn() }) as unknown as ServiceWorker;
}
function state(value: ServiceWorker, next: ServiceWorkerState) {
  Object.assign(value, { state: next });
  value.dispatchEvent(new Event("statechange"));
}

describe("update lifecycle feedback", () => {
  let registration: ServiceWorkerRegistration;
  let controller: UpdateController;
  let update: ReturnType<typeof vi.fn>;
  let requested: ReturnType<typeof vi.fn<(value: boolean) => void>>;
  beforeEach(() => {
    // Establish one clock before update-safety records any interaction.
    vi.useFakeTimers({ now: 0 });
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: new EventTarget() });
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    update = vi.fn(async () => {}); requested = vi.fn();
    registration = Object.assign(new EventTarget(), { installing: null, waiting: null, update }) as unknown as ServiceWorkerRegistration;
    setUpdateRoute("/about");
    controller = new UpdateController(registration, false, vi.fn(), requested);
  });
  afterEach(() => { controller.dispose(); vi.useRealTimers(); vi.unstubAllGlobals(); });
  function start() { controller.start(); render(<UpdateDetails />); }
  function install(value = worker()) {
    Object.assign(registration, { installing: value });
    registration.dispatchEvent(new Event("updatefound"));
    return value;
  }

  it("renders only the installing worker's latest valid progress and keeps validation separate", async () => {
    start();
    let first!: ServiceWorker;
    await act(async () => { first = install(); });
    const progress = {buildId:'abc1234',sequence:1,stage:'downloading',totalBytes:16_000_000,preparedBytes:8_000_000,reusedBytes:6_000_000,downloadedBytes:3_000_000};
    const send = (source: ServiceWorker, value: object) => act(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message',{source,data:{type:'SAME_PAGE_INSTALL_PROGRESS',progress:value}})));
    send(worker(),progress);
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('value');
    send(first,progress);
    expect(screen.getByRole('progressbar')).toHaveAttribute('value','8000000');
    expect(screen.getByText('50%')).toBeInTheDocument();
    expect(screen.getByText('本机复用 6.0 MB · 已接收下载资源 3.0 MB')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '取消下载' })).toBeNull(); // Older installer.
    send(first,{...progress,sequence:0});
    expect(screen.getByText('50%')).toBeInTheDocument();
    act(()=>vi.advanceTimersByTime(300_001));
    send(first,{...progress,sequence:2,cancellable:true,stage:'verifying',preparedBytes:16_000_000});
    expect(screen.queryByRole('button', { name: '取消下载' })).toBeNull();
    expect(screen.getByText('更新准备较慢，仍在后台进行，可以继续使用')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('value');
    expect(screen.getByText('正在校验并保存资源…')).toBeInTheDocument();
    expect(screen.getByRole('button',{name:'准备中…'})).toBeDisabled();
    let second!: ServiceWorker;
    await act(async()=>{second=install();});
    send(first,{...progress,sequence:3});
    expect(screen.queryByText('50%')).not.toBeInTheDocument();
    send(second,{...progress,sequence:1,buildId:'def5678'});
    act(()=>{Object.assign(registration,{installing:null,waiting:second});state(second,'installed');});
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.getByRole('button',{name:'重新加载并更新'})).toBeEnabled();
  });

  it("accepts a late final snapshot for the initial install without keeping stale readiness on later checks",async()=>{
    Object.defineProperty(navigator.serviceWorker,'controller',{configurable:true,value:null});
    Object.assign(registration,{active:null});
    start();
    render(<MemoryRouter><ResourcePreparation install /></MemoryRouter>);
    let installing!: ServiceWorker;
    await act(async()=>{installing=install();});
    const progress={buildId:'abc1234',sequence:1,stage:'verifying',totalBytes:100,preparedBytes:100,reusedBytes:0,downloadedBytes:100};
    const send=(value: object)=>act(()=>navigator.serviceWorker.dispatchEvent(new MessageEvent('message',{source:installing,data:{type:'SAME_PAGE_INSTALL_PROGRESS',progress:value}})));
    send(progress);
    act(()=>{Object.assign(registration,{active:installing,installing:null});state(installing,'activated');});
    expect(screen.queryByText(/应用和播放器资源已准备好。乐谱/)).not.toBeInTheDocument();
    send({...progress,sequence:2,stage:'ready'});
    expect(screen.getByText(/应用和播放器资源已准备好。乐谱/)).toBeInTheDocument();
    await act(async()=>{await controller.check();});
    expect(screen.queryByText(/应用和播放器资源已准备好。乐谱/)).not.toBeInTheDocument();
  });

  it("immediately disables the single checking button and coalesces clicks and foreground checks", async () => {
    const pending = deferred(); update.mockReturnValue(pending.promise);
    start();
    expect(screen.getByRole("button", { name: "检查中…" })).toBeDisabled();
    act(() => { void controller.check(); controller.foregroundCheck(); });
    fireEvent.click(screen.getByRole("button"));
    expect(update).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveAttribute("aria-atomic", "true");
    await act(async () => pending.resolve());
    expect(screen.getByText("检查完成，当前版本继续运行")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "检查更新" })).toBeEnabled();
  });

  it("waits for a slow installation after update() resolves, then offers only the reload action", async () => {
    start();
    let installing!: ServiceWorker;
    await act(async () => { installing = install(); });
    expect(screen.getByText("正在准备更新…，可以继续使用")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "准备中…" })).toBeDisabled();
    act(() => controller.foregroundCheck());
    expect(update).toHaveBeenCalledTimes(1);
    act(() => {
      Object.assign(registration, { installing: null, waiting: installing });
      state(installing, "installed");
    });
    expect(screen.getByText("更新已准备好")).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "重新加载并更新" })).toBeEnabled();
  });

  it("makes install failure visible and allows a fresh installation on retry", async () => {
    start();
    let first!: ServiceWorker;
    await act(async () => { first = install(); });
    act(() => { Object.assign(registration, { installing: null }); state(first, "redundant"); });
    expect(screen.getByText("更新准备失败，请重试；当前版本仍可使用")).toBeInTheDocument();
    const second = worker();
    update.mockImplementationOnce(async () => { install(second); });
    await act(async () => { await controller.check(); });
    expect(screen.getByRole("button", { name: "准备中…" })).toBeDisabled();
    act(() => state(first, "installed"));
    expect(screen.getByText("正在准备更新…，可以继续使用")).toBeInTheDocument();
    act(() => { Object.assign(registration, { installing: null, waiting: second }); state(second, "installed"); });
    expect(screen.getByText("更新已准备好")).toBeInTheDocument();
  });

  it("preserves an already waiting release when a newer installer fails", async () => {
    const waiting = worker();
    Object.assign(registration, { waiting });
    start();
    let newer!: ServiceWorker;
    await act(async () => { newer = install(); });
    act(() => { Object.assign(registration, { installing: null }); state(newer, "redundant"); });
    expect(screen.getByText("更新已准备好")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新加载并更新" })).toBeEnabled();
  });

  it("allows immediate retry after install failure even if update() has not settled", async () => {
    const pending = deferred(); update.mockReturnValueOnce(pending.promise);
    start();
    act(() => { const installing = install(); Object.assign(registration, { installing: null }); state(installing, "redundant"); });
    await act(async () => { await controller.check(); });
    expect(update).toHaveBeenCalledTimes(2);
    await act(async () => pending.resolve());
    expect(screen.getByText("检查完成，当前版本继续运行")).toBeInTheDocument();
  });

  it("keeps observing a slow installation through the download budget and a later completion", async () => {
    start();
    let installing!: ServiceWorker;
    await act(async () => { installing = install(); });
    act(() => vi.advanceTimersByTime(120000));
    expect(screen.getByText("正在准备更新…，可以继续使用")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(180000));
    expect(screen.getByText("更新准备较慢，仍在后台进行，可以继续使用")).toBeInTheDocument();
    await act(async () => { controller.tick(); await controller.check(); });
    expect(update).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "准备中…" })).toBeDisabled();
    act(() => {
      Object.assign(registration, { installing: null, waiting: installing });
      state(installing, "installed");
    });
    expect(screen.getByRole("button", { name: "重新加载并更新" })).toBeEnabled();
  });

  it("reports an actual failure after slow feedback and permits a manual retry", async () => {
    start();
    let installing!: ServiceWorker;
    await act(async () => { installing = install(); });
    act(() => vi.advanceTimersByTime(300000));
    act(() => { Object.assign(registration, { installing: null }); state(installing, "redundant"); });
    expect(screen.getByText("更新准备失败，请重试；当前版本仍可使用")).toBeInTheDocument();
    await act(async () => { await controller.check(); });
    expect(update).toHaveBeenCalledTimes(2);
    expect(screen.getByText("检查完成，当前版本继续运行")).toBeInTheDocument();
  });

  it("fences a timed out check so its late failure cannot replace a newer result", async () => {
    const pending = deferred(); update.mockReturnValueOnce(pending.promise);
    start();
    act(() => vi.advanceTimersByTime(30000));
    expect(screen.getByRole("button", { name: "重试检查更新" })).toBeEnabled();
    await act(async () => { await controller.check(); });
    await act(async () => pending.reject(new Error("old network error")));
    expect(screen.getByText("检查完成，当前版本继续运行")).toBeInTheDocument();
  });

  it("ignores callbacks from a disposed registration lifetime", async () => {
    const pending = deferred(); update.mockReturnValueOnce(pending.promise);
    start();
    let old!: ServiceWorker;
    act(() => { old = install(); controller.dispose(); });
    controller = new UpdateController(registration, false, vi.fn(), requested);
    Object.assign(registration, { installing: null, waiting: worker() });
    await act(async () => { controller.start(); });
    await act(async () => { pending.resolve(); state(old, "redundant"); });
    expect(screen.getByText("更新已准备好")).toBeInTheDocument();
  });

  it("does not overwrite an active handover with a late check or an install event", async () => {
    const pending = deferred(); update.mockReturnValueOnce(pending.promise);
    Object.assign(registration, { waiting: worker() });
    vi.stubGlobal("MessageChannel", class { port1 = { close: vi.fn() }; port2 = {}; });
    start();
    act(() => controller.apply());
    await act(async () => { pending.resolve(); install(); });
    expect(screen.getByRole("button", { name: "更新中…" })).toBeDisabled();
    expect(requested).toHaveBeenLastCalledWith(true);
  });

  it("reports a lost waiting worker instead of silently ignoring apply", async () => {
    Object.assign(registration, { waiting: worker() });
    start(); await act(async () => {});
    Object.assign(registration, { waiting: null });
    act(() => controller.apply());
    expect(screen.getByText("已准备的更新暂不可用，请重新检查更新")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重试检查更新" })).toBeEnabled();
  });

  it("only offers a confirmed retry for the same capable waiting worker", async () => {
    let port!: { onmessage?: (event: MessageEvent) => void };
    vi.stubGlobal("MessageChannel", class {
      port1 = { close: vi.fn(), onmessage: undefined }; port2 = {};
      constructor() { port = this.port1; }
    });
    const waiting = worker(), next = worker();
    Object.assign(registration, { waiting });
    start(); await act(async () => {});
    const { result } = renderHook(useUpdateStatus);
    const veto = (reply: object) => act(() => {
      controller.apply();
      port.onmessage?.(new MessageEvent("message", { data: { safe: false, ...reply } }));
    });
    veto({});
    expect(result.current.deferred?.updateNow).toBeUndefined();
    veto({ confirmBuild: "b".repeat(40) });
    const retry = result.current.deferred!.updateNow!;
    expect(retry).toBeTypeOf("function");
    Object.assign(registration, { waiting: next });
    act(() => retry());
    expect(waiting.postMessage).toHaveBeenCalledTimes(2);
    expect(next.postMessage).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(11000); controller.autoApply(); });
    expect(next.postMessage).toHaveBeenCalledWith({ type: "SAME_PAGE_SAFE_UPDATE", requested: true, automatic: true }, expect.any(Array));
    act(() => port.onmessage?.(new MessageEvent("message", { data: { safe: false, confirmBuild: "c".repeat(40) } })));
    expect(result.current.deferred?.updateNow).toBeUndefined();
    expect(screen.getByText("更新已准备好")).toBeInTheDocument();
  });

  it("keeps blocked guidance on foreground and ignores a prior port after a retry", async () => {
    const ports: { onmessage?: (event: MessageEvent) => void; close: () => void }[] = [];
    vi.stubGlobal("MessageChannel", class {
      port1 = { close: vi.fn() }; port2 = {};
      constructor() { ports.push(this.port1); }
    });
    Object.assign(registration, { waiting: worker() });
    start(); await act(async () => {});
    act(() => { controller.apply(); ports[0].onmessage?.(new MessageEvent("message", { data: { safe: false } })); });
    expect(screen.getByText(/请先在其他合谱窗口完成操作/)).toBeInTheDocument();
    act(() => controller.foregroundCheck());
    expect(screen.getByText(/请先在其他合谱窗口完成操作/)).toBeInTheDocument();
    act(() => {
      controller.apply();
      ports[0].onmessage?.(new MessageEvent("message", { data: { safe: false } }));
      ports[1].onmessage?.(new MessageEvent("message", { data: { safe: true } }));
    });
    expect(screen.getByText("正在应用更新…")).toBeInTheDocument();
  });

  it("distinguishes unavailable shell resources from another window veto", async () => {
    let port!: { onmessage?: (event: MessageEvent) => void; close: () => void };
    vi.stubGlobal("MessageChannel", class {
      port1 = { close: vi.fn() }; port2 = {};
      constructor() { port = this.port1; }
    });
    Object.assign(registration, { waiting: worker() });
    start(); await act(async () => {});
    act(() => { controller.apply(); port.onmessage?.(new MessageEvent("message", { data: { safe: false, reason: "incomplete" } })); });
    expect(screen.getByText("更新准备失败，请重试；当前版本仍可使用")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新加载并更新" })).toBeEnabled();
  });

  it("checks once for a superseded waiting worker and never retries it if update returns unchanged", async () => {
    let port!: { onmessage?: (event: MessageEvent) => void };
    vi.stubGlobal("MessageChannel", class {
      port1 = { close: vi.fn(), onmessage: undefined }; port2 = {};
      constructor() { port = this.port1; }
    });
    const old = worker();
    Object.assign(registration, { waiting: old });
    start(); await act(async () => {});
    update.mockClear();
    await act(async () => {
      controller.apply();
      port.onmessage?.(new MessageEvent("message", { data: { safe: false, reason: "stale" } }));
    });
    expect(screen.getByRole("button", { name: "重试检查更新" })).toBeEnabled();
    act(() => { vi.advanceTimersByTime(11000); controller.tick(); });
    expect(old.postMessage).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
    act(() => {
      const next = install();
      Object.assign(registration, { installing: null, waiting: next });
      state(next, "installed");
    });
    expect(screen.getByText("更新已准备好")).toBeInTheDocument();
  });

  it("keeps one deferred timestamp across automatic retries and clears it after approval", async () => {
    const ports: { onmessage?: (event: MessageEvent) => void; close: () => void }[] = [];
    vi.stubGlobal("MessageChannel", class {
      port1 = { close: vi.fn() }; port2 = {};
      constructor() { ports.push(this.port1); }
    });
    const waiting = worker(); Object.assign(registration, { waiting });
    start(); await act(async () => {});
    const { result } = renderHook(useUpdateStatus);
    act(() => { controller.apply(); ports[0].onmessage?.(new MessageEvent("message", { data: { safe: false } })); });
    expect(result.current.deferred).toEqual({ worker: waiting, since: 0 });
    act(() => { vi.advanceTimersByTime(11000); controller.autoApply(); });
    expect(result.current.phase).toBe("applying");
    expect(result.current.deferred).toEqual({ worker: waiting, since: 0 });
    act(() => ports[1].onmessage?.(new MessageEvent("message", { data: { safe: false } })));
    expect(result.current.deferred).toEqual({ worker: waiting, since: 0 });
    act(() => { controller.apply(); ports[2].onmessage?.(new MessageEvent("message", { data: { safe: true } })); });
    expect(result.current.deferred).toBeUndefined();
  });

  it("does not classify local busy work, incomplete resources, timeout or send failures as deferred windows", async () => {
    const ports: { onmessage?: (event: MessageEvent) => void; close: () => void }[] = [];
    vi.stubGlobal("MessageChannel", class {
      port1 = { close: vi.fn() }; port2 = {};
      constructor() { ports.push(this.port1); }
    });
    const waiting = worker(); Object.assign(registration, { waiting });
    start(); await act(async () => {});
    const { result } = renderHook(useUpdateStatus);
    const release = holdUpdate();
    try { act(() => controller.apply()); expect(ports).toHaveLength(0); expect(result.current.deferred).toBeUndefined(); }
    finally { release(); }
    act(() => { controller.apply(); ports[0].onmessage?.(new MessageEvent("message", { data: { safe: false } })); });
    expect(result.current.deferred).toBeDefined();
    act(() => { controller.apply(); ports[1].onmessage?.(new MessageEvent("message", { data: { safe: false, reason: "incomplete" } })); });
    expect(result.current.deferred).toBeUndefined();
    act(() => { controller.apply(); vi.advanceTimersByTime(10000); });
    expect(result.current.deferred).toBeUndefined();
    vi.mocked(waiting.postMessage).mockImplementationOnce(() => { throw new Error("send failed"); });
    act(() => controller.apply());
    expect(result.current.deferred).toBeUndefined();
  });

  it("clears deferred state when the waiting worker changes, disappears or a fresh check begins", async () => {
    let port!: { onmessage?: (event: MessageEvent) => void; close: () => void };
    vi.stubGlobal("MessageChannel", class {
      port1 = { close: vi.fn() }; port2 = {};
      constructor() { port = this.port1; }
    });
    Object.assign(registration, { waiting: worker() });
    start(); await act(async () => {});
    const { result } = renderHook(useUpdateStatus);
    const veto = () => { controller.apply(); port.onmessage?.(new MessageEvent("message", { data: { safe: false } })); };
    act(veto); expect(result.current.deferred).toBeDefined();
    Object.assign(registration, { waiting: worker() });
    act(() => controller.autoApply()); expect(result.current.deferred).toBeUndefined();
    act(veto); expect(result.current.deferred).toBeDefined();
    Object.assign(registration, { waiting: null });
    act(() => controller.autoApply()); expect(result.current.deferred).toBeUndefined();
    Object.assign(registration, { waiting: worker() });
    act(veto); expect(result.current.deferred).toBeDefined();
    await act(async () => { await controller.check(); });
    expect(result.current.deferred).toBeUndefined();
  });

  it("keeps a slow handover retryable and accepts its late acknowledgment", async () => {
    let port!: { onmessage?: (event: MessageEvent) => void; close: () => void };
    vi.stubGlobal("MessageChannel", class {
      port1 = { close: vi.fn() }; port2 = {};
      constructor() { port = this.port1; }
    });
    Object.assign(registration, { waiting: worker() });
    start(); await act(async () => {});
    act(() => { controller.apply(); vi.advanceTimersByTime(10000); });
    expect(screen.getByText("尚未收到更新确认，可稍后重试；已准备的资源会保留")).toBeInTheDocument();
    expect(requested).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole("button", { name: "重新加载并更新" })).toBeEnabled();
    const original = port;
    act(() => { vi.advanceTimersByTime(20000); controller.tick(); });
    expect(registration.waiting?.postMessage).toHaveBeenCalledTimes(1);
    act(() => original.onmessage?.(new MessageEvent("message", { data: { safe: true } })));
    expect(screen.getByRole("button", { name: "更新中…" })).toBeDisabled();
  });

  it.each(["acknowledged", "activating"])("does not report a slow %s handover as failed", async mode => {
    let port!: { onmessage?: (event: MessageEvent) => void; close: () => void };
    vi.stubGlobal("MessageChannel", class {
      port1 = { close: vi.fn() }; port2 = {};
      constructor() { port = this.port1; }
    });
    const waiting = worker(); Object.assign(registration, { waiting });
    start(); await act(async () => {});
    act(() => {
      controller.apply();
      if (mode === "acknowledged") port.onmessage?.(new MessageEvent("message", { data: { safe: true } }));
      else { Object.assign(registration, { waiting: null, active: waiting }); state(waiting, "activating"); }
      vi.advanceTimersByTime(10000);
    });
    expect(screen.getByText("更新切换较慢，仍在进行，请稍候…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "更新中…" })).toBeDisabled();
    expect(requested).toHaveBeenLastCalledWith(true);
    act(() => controller.apply());
    expect(waiting.postMessage).toHaveBeenCalledTimes(1);
  });

  it("replaces a slow attempt on retry and reports a genuinely redundant worker", async () => {
    const ports: { onmessage?: (event: MessageEvent) => void; close: () => void }[] = [];
    vi.stubGlobal("MessageChannel", class {
      port1 = { close: vi.fn() }; port2 = {};
      constructor() { ports.push(this.port1); }
    });
    const waiting = worker(); Object.assign(registration, { waiting });
    start(); await act(async () => {});
    act(() => { controller.apply(); vi.advanceTimersByTime(10000); controller.apply(); });
    expect(ports[0].close).toHaveBeenCalledOnce();
    act(() => ports[0].onmessage?.(new MessageEvent("message", { data: { safe: false } })));
    expect(screen.getByRole("button", { name: "更新中…" })).toBeDisabled();
    act(() => { Object.assign(registration, { waiting: null }); state(waiting, "redundant"); });
    expect(screen.getByText("已准备的更新暂不可用，请重新检查更新")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重试检查更新" })).toBeEnabled();
    expect(requested).toHaveBeenLastCalledWith(false);
    expect(ports[1].close).toHaveBeenCalledOnce();
  });

  it("automatically applies a ready release only after safe idle and preserves manual bypass of idle", async () => {
    const waiting = worker(); Object.assign(registration, { waiting });
    vi.stubGlobal("MessageChannel", class { port1 = { close: vi.fn() }; port2 = {}; });
    start(); await act(async () => {});
    act(() => controller.autoApply()); expect(waiting.postMessage).not.toHaveBeenCalled();
    const release = holdUpdate();
    act(() => { vi.advanceTimersByTime(3001); controller.autoApply(); });
    expect(waiting.postMessage).not.toHaveBeenCalled();
    release();
    act(() => { noteUpdateInteraction(); controller.apply(); });
    expect(waiting.postMessage).toHaveBeenCalledWith({ type: "SAME_PAGE_SAFE_UPDATE", requested: true }, expect.any(Array));
  });

  it("keeps automatic application out of readers, focused inputs and hidden pages, then starts when safe", async () => {
    const waiting = worker(); Object.assign(registration, { waiting });
    vi.stubGlobal("MessageChannel", class { port1 = { close: vi.fn() }; port2 = {}; });
    start(); await act(async () => {});
    setUpdateRoute('/choirs/test/scores/score'); vi.advanceTimersByTime(4000);
    controller.autoApply(); expect(waiting.postMessage).not.toHaveBeenCalled();
    setUpdateRoute('/drives'); vi.advanceTimersByTime(4000);
    const input = document.createElement('input'); document.body.append(input); input.focus();
    controller.autoApply(); expect(waiting.postMessage).not.toHaveBeenCalled(); input.remove();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    controller.autoApply(); expect(waiting.postMessage).not.toHaveBeenCalled();
    expect(canAcceptUpdate()).toBe(true); // Safe hidden windows can acknowledge handover without reloading.
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    controller.autoApply();
    expect(waiting.postMessage).toHaveBeenCalledWith({ type: "SAME_PAGE_SAFE_UPDATE", requested: true, automatic: true }, expect.any(Array));
    expect(requested).toHaveBeenLastCalledWith(false);
  });

  it("exposes registration timeout and retries registration rather than claiming there is no update", () => {
    controller.dispose();
    const retry = vi.fn();
    controller = new UpdateController(undefined, false, retry, requested);
    start();
    expect(screen.getByRole("button", { name: "准备中…" })).toBeDisabled();
    act(() => vi.advanceTimersByTime(30000));
    act(() => { void controller.check(); });
    expect(retry).toHaveBeenCalledOnce();
  });

  it("reports offline startup without a registration and can retry after reconnecting", () => {
    controller.dispose();
    const retry = vi.fn();
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    controller = new UpdateController(undefined, false, retry, requested);
    start();
    expect(screen.getByText("联网后可检查更新")).toBeInTheDocument();
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    act(() => { void controller.check(); });
    expect(retry).toHaveBeenCalledOnce();
  });

  it("checks every thirty minutes in the foreground, without applying in a reader", async () => {
    start(); await act(async () => {});
    setUpdateRoute('/choirs/test/scores/score');
    await act(async () => { vi.advanceTimersByTime(30 * 60000 - 1); controller.tick(); });
    expect(update).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(1); controller.tick(); });
    expect(update).toHaveBeenCalledTimes(2);
    const waiting = worker(); Object.assign(registration, { waiting });
    await act(async () => { await controller.check(); controller.tick(); });
    expect(waiting.postMessage).not.toHaveBeenCalled();
  });

  it("defers overdue checks while hidden or offline, and checks on return", async () => {
    start(); await act(async () => {});
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    await act(async () => { vi.advanceTimersByTime(30 * 60000); controller.tick(); controller.foregroundCheck(); });
    expect(update).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    await act(async () => { controller.tick(); controller.foregroundCheck(); });
    expect(update).toHaveBeenCalledTimes(1);
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    await act(async () => { controller.foregroundCheck(); });
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("coalesces foreground and reconnect requests, then honors a queued check after the minimum gap", async () => {
    start(); await act(async () => {});
    await act(async () => { controller.foregroundCheck(); controller.foregroundCheck(); controller.tick(); });
    expect(update).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(29999); controller.tick(); });
    expect(update).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(1); controller.tick(); controller.foregroundCheck(); });
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("backs off failed checks, caps retries at thirty minutes and resets after success", async () => {
    update.mockRejectedValue(new TypeError('network unavailable'));
    start(); await act(async () => {});
    for (const delay of [30000, 60000, 120000, 240000, 480000, 960000, 1800000, 1800000]) {
      const calls = update.mock.calls.length;
      await act(async () => { controller.foregroundCheck(); vi.advanceTimersByTime(delay - 1); controller.tick(); });
      expect(update).toHaveBeenCalledTimes(calls);
      await act(async () => { vi.advanceTimersByTime(1); controller.tick(); });
      expect(update).toHaveBeenCalledTimes(calls + 1);
    }
    update.mockResolvedValueOnce(undefined);
    await act(async () => { await controller.check(); }); // Manual bypasses backoff.
    const calls = update.mock.calls.length;
    await act(async () => { vi.advanceTimersByTime(30000); controller.foregroundCheck(); });
    expect(update).toHaveBeenCalledTimes(calls + 1);
    await act(async () => { vi.advanceTimersByTime(29999); controller.tick(); });
    expect(update).toHaveBeenCalledTimes(calls + 1);
    await act(async () => { vi.advanceTimersByTime(1); controller.tick(); });
    expect(update).toHaveBeenCalledTimes(calls + 2);
  });

  it("retries a timed out check automatically and ignores its late result", async () => {
    const pending = deferred(); update.mockReturnValueOnce(pending.promise);
    start();
    await act(async () => { vi.advanceTimersByTime(59999); controller.tick(); });
    expect(update).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(1); controller.tick(); });
    expect(update).toHaveBeenCalledTimes(2);
    await act(async () => { pending.reject(new Error('late error')); });
    expect(screen.getByText("检查完成，当前版本继续运行")).toBeInTheDocument();
  });

  it("retains prepared update actions after a failed or timed out manual check", async () => {
    Object.assign(registration, { waiting: worker() });
    update.mockRejectedValueOnce(new TypeError('network unavailable'));
    start(); await act(async () => {});
    expect(screen.getByRole("button", { name: "重新加载并更新" })).toBeEnabled();
    const pending = deferred(); update.mockReturnValueOnce(pending.promise);
    act(() => { void controller.check(); vi.advanceTimersByTime(30000); });
    expect(screen.getByRole("button", { name: "重新加载并更新" })).toBeEnabled();
    await act(async () => pending.resolve());
    expect(screen.getByRole("button", { name: "重新加载并更新" })).toBeEnabled();
  });

  it("preserves registration backoff across retries and recovers after reconnecting", async () => {
    controller.dispose();
    const schedule = new UpdateCheckSchedule(), retry = vi.fn();
    const failedRegistration = () => new UpdateController(undefined, true, retry, requested, schedule);
    controller = failedRegistration(); start();
    await act(async () => { vi.advanceTimersByTime(30000); controller.tick(); });
    expect(retry).toHaveBeenCalledTimes(1);
    act(() => { controller.dispose(); controller = failedRegistration(); controller.start(); });
    await act(async () => { vi.advanceTimersByTime(30000); controller.foregroundCheck(); controller.tick(); });
    expect(retry).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(30000); controller.tick(); });
    expect(retry).toHaveBeenCalledTimes(2);
    act(() => { controller.dispose(); controller = new UpdateController(registration, false, retry, requested, schedule); controller.start(); });
    await act(async () => {});
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("does not poll or hand over a prepared update, and stops all checks after disposal", async () => {
    Object.assign(registration, { waiting: worker() });
    start(); await act(async () => {});
    const release = holdUpdate();
    try {
      await act(async () => { vi.advanceTimersByTime(30 * 60000); controller.tick(); controller.foregroundCheck(); });
      expect(update).toHaveBeenCalledTimes(1);
      expect(registration.waiting?.postMessage).not.toHaveBeenCalled();
      act(() => controller.dispose());
      Object.assign(registration, { waiting: null });
      await act(async () => { controller.tick(); controller.foregroundCheck(); await controller.check(); });
      expect(update).toHaveBeenCalledTimes(1);
    } finally { release(); }
  });

  it("honestly reports unsupported browsers", () => {
    Reflect.deleteProperty(navigator, "serviceWorker");
    start();
    expect(screen.getByText("当前浏览器不支持应用内更新，请关闭页面后重新打开")).toBeInTheDocument();
    expect(screen.getByRole("button")).toBeDisabled();
  });
});
