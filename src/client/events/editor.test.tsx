import { createMemoryRouter, Outlet, RouterProvider } from "react-router-dom";
import { NavigationProvider } from "../navigation/navigation";
import { useAppNavigation } from "../navigation/navigation-context";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { DriveEvent } from "../../shared/events";
import { Editor } from "./editor";

it("keeps the draft on its original revision until the editor is explicitly reopened", () => {
  const event: DriveEvent = {
    id: "event", series: "series", revision: 0, title: "Meeting", place: "A", note: "", category: "Club",
    starts: new Date(2030, 5, 3, 14).getTime(), ends: new Date(2030, 5, 3, 15).getTime(), zone: "UTC",
    rsvp: true, attendance: false, resources: [], invite: null, people: [], cancelled: 0, completed: 0,
  };
  const save = vi.fn().mockResolvedValue(false), close = vi.fn();
  const later = { ...event, id: "later", starts: event.starts + 604800000, ends: event.ends + 604800000 };
  const form = (current: DriveEvent, next = later) => <Editor event={current} disabled={false} save={save} close={close}
    data={{ events: [current, next], members: [], resources: [], actor: "owner", take: true, edit: true }} />;
  const view = render(form(event));
  fireEvent.change(screen.getByLabelText("说明"), { target: { value: "Draft" } });
  const future = screen.getByLabelText("本次及以后");
  fireEvent.click(future);
  view.rerender(form(event, { ...later, revision: 1, place: "B" }));
  expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  expect(screen.getByLabelText("说明")).toHaveValue("Draft");
  fireEvent.click(future);
  expect(screen.getByRole("button", { name: "保存" })).toBeEnabled();
  const updated = { ...event, revision: 1, place: "B" };
  view.rerender(form(updated));
  expect(screen.getByLabelText("说明")).toHaveValue("Draft");
  expect(screen.getByLabelText("地点")).toHaveValue("A");
  expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  fireEvent.submit(view.container.querySelector("form")!);
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "放弃草稿并查看最新活动" }));
  expect(close).toHaveBeenCalledOnce();
  view.unmount();
  render(form(updated));
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ revision: 1, details: expect.objectContaining({ place: "B" }) }));
});

it("edits in the event's calendar and preserves exact instants for a title change", () => {
  const starts = Date.UTC(2026, 11, 31, 16, 30, 15);
  const event: DriveEvent = {
    id: "a", series: "a", revision: 1, title: "A", place: "", note: "", category: "Rehearsal", preset: "rehearsal",
    starts, ends: starts + 3600000, zone: "Asia/Shanghai",
    rsvp: false, attendance: true, resources: [], invite: null, people: [], cancelled: 0, completed: 0,
  };
  const save = vi.fn().mockResolvedValue(false);
  const { container } = render(<Editor event={event} disabled={false} save={save} close={vi.fn()}
    data={{ events: [event], members: [], resources: [], actor: "owner", take: true, edit: true }} />);
  const input = (name: string) => container.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  expect(input("category")).toHaveValue("排练");
  expect(input("date")).toHaveValue("2027-01-01");
  expect(input("start")).toHaveValue("00:30");
  fireEvent.change(input("title"), { target: { value: "B" } });
  fireEvent.submit(container.querySelector("form")!);
  expect(save.mock.calls[0][0]).toMatchObject({
    details: { title: "B", zone: event.zone, preset: "rehearsal" }, slot: { starts, ends: event.ends },
  });
  fireEvent.change(input("start"), { target: { value: "00:45" } });
  fireEvent.submit(container.querySelector("form")!);
  expect(save.mock.calls[1][0].slot.starts).toBe(Date.UTC(2026, 11, 31, 16, 45));
});

it("creates an uncategorized event without collecting replies or attendance by default", () => {
  const save = vi.fn().mockResolvedValue(false);
  render(<Editor disabled={false} save={save} close={vi.fn()}
    data={{ events: [], members: [], resources: [], actor: "owner", take: true, edit: true }} />);
  fireEvent.change(screen.getByLabelText("活动名称"), { target: { value: "交流会" } });
  expect(screen.getByLabelText("分类")).toHaveValue("");
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(save.mock.calls[0][0].details).toMatchObject({ category: "", rsvp: false, attendance: false });
});

it("keeps an offline event draft until the user explicitly discards it", async () => {
  const save = vi.fn(), close = vi.fn();
  const event: DriveEvent = {
    id: "event", series: "series", revision: 1, title: "合排", place: "", note: "", category: "",
    starts: Date.now() + 3600000, ends: Date.now() + 7200000, zone: "UTC",
    rsvp: false, attendance: false, resources: [], invite: null, people: [], cancelled: 0, completed: 0,
  };
  render(<Editor event={event} disabled save={save} close={close}
    data={{ events: [event], members: [], resources: [], actor: "owner", take: true, edit: true }} />);
  const title = screen.getByLabelText("活动名称");
  fireEvent.change(title, { target: { value: "春季合排" } });
  const back = screen.getByRole("button", { name: "返回" });
  fireEvent.click(back);
  fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
  expect(title).toHaveValue("春季合排");
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(back);
  fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(save).not.toHaveBeenCalled();
});

it("asks only once when leaving a new event through the header and router", async () => {
  function NewEvent() {
    const navigation = useAppNavigation();
    return <Editor disabled save={vi.fn()} close={() => navigation.back("/events")}
      data={{ events: [], members: [], resources: [], actor: "owner", take: true, edit: true }} />;
  }
  const router = createMemoryRouter([{ element: <NavigationProvider><Outlet /></NavigationProvider>, children: [
    { path: "/events", element: <h1>日程</h1> },
    { path: "/events/new", element: <NewEvent /> },
  ] }], { initialEntries: ["/events", "/events/new"] });
  render(<RouterProvider router={router} />);
  fireEvent.change(screen.getByLabelText("活动名称"), { target: { value: "合排" } });
  fireEvent.click(screen.getByRole("button", { name: "返回" }));
  fireEvent.click(await screen.findByRole("button", { name: "放弃修改" }));
  expect(await screen.findByRole("heading", { name: "日程" })).toBeInTheDocument();
});
