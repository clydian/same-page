import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NavigationProvider } from "../navigation/navigation";
import { InstallProvider } from "./install-provider";
import { InstallButton } from "./install-entry";
import { DrivePreparation } from "../score-library/drive-preparation";
import { desktopInstallGuide, detectInstallGuide } from "./install-context";

function mount() {
  return render(<MemoryRouter><NavigationProvider><InstallProvider><InstallButton /><DrivePreparation /></InstallProvider></NavigationProvider></MemoryRouter>);
}
beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => Object.assign(new EventTarget(), { matches: query === "(display-mode: browser)" }));
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key), clear: () => values.clear() });
});
afterEach(() => { window.localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("keeps manual help available without a native prompt, and copies no invite or auth data", async () => {
  mount();
  fireEvent.click(screen.getAllByRole("button", { name: "添加到桌面" })[0]);
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "已了解，打开安装提示" })).not.toBeInTheDocument();
  expect(await screen.findByRole("textbox", { name: "合谱网址", hidden: true })).toHaveValue(`${location.origin}/app/install`);
});

it("consumes a deferred prompt once and keeps help after cancellation", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Chrome/125");
  mount();
  const prompt = vi.fn().mockResolvedValue({ outcome: "dismissed" });
  const event = new Event("beforeinstallprompt", { cancelable: true });
  Object.defineProperty(event, "prompt", { value: prompt });
  act(() => { window.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(false);
  expect(prompt).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "怎么安装" }));
  expect(prompt).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "添加到桌面" }));
  await act(async () => {});
  expect(prompt).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("status")).toHaveTextContent("已取消安装");
  expect(screen.getByRole("complementary", { name: "安装建议", hidden: true })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "已了解，打开安装提示" })).not.toBeInTheDocument();
  act(() => { window.dispatchEvent(new Event("appinstalled")); });
  expect(screen.getByText("桌面没有合谱图标？")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "添加到桌面" })).not.toBeInTheDocument();
});

it("offers guidance immediately, remembers dismissal and keeps home help", () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("iPhone Safari");
  const view = mount();
  fireEvent.click(screen.getByRole("button", { name: "关闭安装建议" }));
  expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  view.unmount();
  mount();
  expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "添加到主屏幕" })).toBeInTheDocument();
});

it("checks mode after subscription and on resume, requiring a usable guide", () => {
  let mode = "browser";
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === `(display-mode: ${mode})`,
    addEventListener() { mode = "standalone"; }, removeEventListener() {},
  }));
  mount();
  expect(screen.queryByRole("button", { name: "添加到桌面" })).not.toBeInTheDocument();
  mode = "browser";
  act(() => window.dispatchEvent(new Event("pageshow")));
  expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  offerNativeInstall(vi.fn());
  expect(screen.getByRole("complementary")).toBeInTheDocument();
  mode = "unknown";
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
});

it("keeps manual installation and native offers available in a fullscreen browser", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(display-mode: fullscreen)", addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  mount();
  expect(localStorage.getItem("install-app-seen")).toBeNull();
  const prompt = vi.fn().mockResolvedValue({ outcome: "dismissed" });
  offerNativeInstall(prompt);
  fireEvent.click(screen.getByRole("button", { name: "添加到桌面" }));
  await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "添加到桌面" })));
  expect(prompt).toHaveBeenCalledTimes(1);
});

it.each(["Chrome/131.0", "HeadlessChrome/131.0", "Edg/131.0"])("recognizes desktop %s without a native install offer", token => {
  expect(desktopInstallGuide(`Mozilla/5.0 AppleWebKit/537.36 ${token} Safari/537.36`)).toBe("chromium");
});

it("recognizes iPad desktop UA, iOS Chrome and embedded browsers independently", () => {
  expect(detectInstallGuide("Macintosh Safari", 5)).toBe("safari");
  expect(detectInstallGuide("iPhone CriOS Safari", 5)).toBe("ios-chrome");
  expect(detectInstallGuide("iPhone MicroMessenger", 5)).toBe("ios-external");
  expect(detectInstallGuide("Android; wv)", 5)).toBe("android-external");
  expect(detectInstallGuide("Android QQ/9.1", 5)).toBe("android-external");
  expect(detectInstallGuide("Android MQQBrowser/14.0", 5)).toBe("android");
  expect(detectInstallGuide("iPhone DingTalk", 5)).toBe("ios-external");
});


it.each(["iPhone MicroMessenger", "Android MicroMessenger"])("only shows WeChat guidance after an install click in %s", async (userAgent) => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
  mount();
  expect(screen.getByRole("complementary")).toBeInTheDocument();
  expect(screen.queryByText(/请先.*打开/)).not.toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  const prompt = vi.fn();
  const event = new Event("beforeinstallprompt", { cancelable: true });
  Object.defineProperty(event, "prompt", { value: prompt });
  act(() => { window.dispatchEvent(event); });
  fireEvent.click(screen.getAllByRole("button", { name: "添加到主屏幕" })[0]);
  expect(screen.getAllByText(/先.*打开/).length).toBeGreaterThan(0);
  expect(await screen.findByRole("button", { name: "复制链接", hidden: true })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "已了解，打开安装提示" })).not.toBeInTheDocument();
  expect(prompt).not.toHaveBeenCalled();

});

it("waits for the Android PWA choice and keeps guidance after cancellation", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Android Chrome");
  mount();
  const prompt = vi.fn().mockResolvedValue({ outcome: "dismissed" });
  const event = new Event("beforeinstallprompt", { cancelable: true });
  Object.defineProperty(event, "prompt", { value: prompt });
  act(() => { window.dispatchEvent(event); });
  fireEvent.click(screen.getAllByRole("button", { name: "安装合谱" })[0]);
  expect(prompt).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "添加到主屏幕" }));
  expect(prompt).toHaveBeenCalledTimes(1);
  await act(async () => {});
  const details = screen.getByText("添加时遇到问题？").closest("details");
  expect(details).not.toHaveAttribute("open");
  expect(details).toHaveTextContent("创建桌面快捷方式");
  expect(screen.getByText(/安装后，从桌面或主屏幕/)).toBeInTheDocument();
});

it("recovers from a failed prompt with manual help and consumes a newly offered event", async () => {
  mount();
  const failed = vi.fn().mockRejectedValue(new Error("unavailable"));
  const event = new Event("beforeinstallprompt", { cancelable: true });
  Object.defineProperty(event, "prompt", { value: failed });
  act(() => window.dispatchEvent(event));
  fireEvent.click(screen.getByRole("button", { name: "添加到桌面" }));
  await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "添加到桌面" })));
  expect(screen.getByRole("status")).toHaveTextContent("暂时无法打开安装窗口");
  const accepted = vi.fn().mockResolvedValue({ outcome: "accepted" });
  const next = new Event("beforeinstallprompt", { cancelable: true });
  Object.defineProperty(next, "prompt", { value: accepted });
  act(() => window.dispatchEvent(next));
  await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "添加到桌面" })));
  expect(failed).toHaveBeenCalledTimes(1);
  expect(accepted).toHaveBeenCalledTimes(1);
  expect(screen.getByText("桌面没有合谱图标？")).toBeInTheDocument();
  act(() => window.dispatchEvent(new Event("appinstalled")));
  expect(screen.queryByRole("button", { name: "添加到桌面" })).not.toBeInTheDocument();
});

it("keeps Android permission recovery after acceptance and appinstalled", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Android Chrome");
  mount();
  const prompt = vi.fn().mockResolvedValue({ outcome: "accepted" });
  const event = new Event("beforeinstallprompt", { cancelable: true });
  Object.defineProperty(event, "prompt", { value: prompt });
  act(() => window.dispatchEvent(event));
  fireEvent.click(screen.getAllByRole("button", { name: "安装合谱" })[0]);
  await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "添加到主屏幕" })));
  const help = screen.getByText("桌面没有合谱图标？").closest("details");
  expect(help).not.toHaveAttribute("open");
  expect(help).toHaveTextContent("创建桌面快捷方式");
  act(() => window.dispatchEvent(new Event("appinstalled")));
  expect(screen.getByText("桌面没有合谱图标？")).toBeInTheDocument();
  expect(screen.queryByText("已在合谱应用中打开")).not.toBeInTheDocument();
  expect(prompt).toHaveBeenCalledTimes(1);
});


it("offers Android APK alongside PWA without consuming the prompt on opening", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Android Chrome");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ release: { versionName: "1.0.0", versionCode: 1, size: 2000000, sha256: "a".repeat(64) } }))));
  mount();
  const prompt = vi.fn().mockResolvedValue({ outcome: "dismissed" });
  const event = new Event("beforeinstallprompt", { cancelable: true });
  Object.defineProperty(event, "prompt", { value: prompt });
  act(() => window.dispatchEvent(event));
  fireEvent.click(screen.getAllByRole("button", { name: "安装合谱" })[0]);
  expect(await screen.findByRole("link", { name: "下载 Android 安装包" })).toHaveAttribute("href", "/api/android-release/apk");
  expect(prompt).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "添加到主屏幕" })));
  expect(prompt).toHaveBeenCalledTimes(1);
});

it("never fetches or shows APK installation inside WeChat", () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Android MicroMessenger");
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  mount();
  fireEvent.click(screen.getAllByRole("button", { name: "添加到主屏幕" })[0]);
  expect(screen.queryByText("下载 Android 安装包")).not.toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
});

function offerNativeInstall(prompt: () => Promise<{ outcome: string }>) {
  const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), { prompt });
  act(() => window.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(false);
}

it("uses the drive suggestion click for the native prompt and does not nag after cancellation", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Android Chrome");
  mount();
  const card = within(screen.getByRole("complementary"));
  expect(card.queryByRole("button", { name: "安装合谱" })).toBeNull();
  const prompt = vi.fn().mockResolvedValue({ outcome: "dismissed" });
  offerNativeInstall(prompt);
  expect(prompt).not.toHaveBeenCalled();
  fireEvent.click(card.getByRole("button", { name: "安装合谱" }));
  expect(prompt).toHaveBeenCalledTimes(1);
  await act(async () => {});
  expect(screen.queryByRole("dialog")).toBeNull();
  offerNativeInstall(prompt);
  expect(card.queryByRole("button", { name: "安装合谱" })).toBeNull();
  fireEvent.click(card.getByRole("button", { name: "怎么安装" }));
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(prompt).toHaveBeenCalledTimes(1);
});

it("removes the suggestion after acceptance without opening another dialog", async () => {
  mount();
  const prompt = vi.fn().mockResolvedValue({ outcome: "accepted" });
  offerNativeInstall(prompt);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "安装合谱" })));
  expect(prompt).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("falls back to the manual guide if the native window cannot open", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Chrome/125");
  mount();
  offerNativeInstall(vi.fn().mockRejectedValue(new Error("unavailable")));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "安装合谱" })));
  const guide = within(screen.getByRole("dialog"));
  expect(screen.getByRole("status")).toHaveTextContent("暂时无法打开安装窗口");
  expect(guide.getByText(/投放、保存和分享/)).toBeVisible();
});

it.each(["accepted", "dismissed"])("retires an offer the browser already handled (%s)", async outcome => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Chrome/125");
  mount();
  const prompt = vi.fn();
  const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
    prompt, userChoice: Promise.resolve({ outcome }),
  });
  await act(async () => { window.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(false);
  expect(prompt).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("complementary")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "添加到桌面" }));
  const guide = within(screen.getByRole("dialog"));
  expect(guide.queryByRole("button", { name: "添加到桌面" })).toBeNull();
  if (outcome === "dismissed") expect(guide.getByText(/投放、保存和分享/)).toBeVisible();
  else expect(guide.getByText("桌面没有合谱图标？")).toBeVisible();
});

it("ignores a late browser choice for an older installation offer", async () => {
  mount();
  const first = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
    prompt: vi.fn(), userChoice: Promise.resolve({ outcome: "dismissed" }),
  });
  const latest = vi.fn().mockResolvedValue({ outcome: "accepted" });
  act(() => window.dispatchEvent(first));
  offerNativeInstall(latest);
  await act(async () => {});
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "安装合谱" })));
  expect(latest).toHaveBeenCalledTimes(1);
  expect(first.prompt).not.toHaveBeenCalled();
});
