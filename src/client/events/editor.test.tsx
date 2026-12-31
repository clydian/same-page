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
  const form = (current: DriveEvent) => <Editor event={current} disabled={false} save={save} close={close}
    data={{ events: [current], members: [], resources: [], actor: "owner", take: true, edit: true }} />;
  const view = render(form(event));
  fireEvent.change(screen.getByLabelText("说明"), { target: { value: "Draft" } });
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
