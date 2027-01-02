import { waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { resolveLocalWorkspace } from "../platform/local-workspace";
import { rememberLocalDriveDirectory } from "../score-library/local-drive-directory";
import { announcementStore } from "./cache";

it("rejects pre-removal responses even after another tab restores membership", async () => {
  const workspace = await resolveLocalWorkspace({
    authenticatedUserId: "reader",
    choirId: "drive",
    scoreId: "home",
  });
  const signal = new AbortController().signal;
  const admit = () =>
    rememberLocalDriveDirectory(
      workspace,
      { id: "drive", name: "Group", guestAdmissionMode: "invite" },
      [],
      signal,
      true,
    );
  await admit();
  const a = announcementStore("reader", "drive"),
    b = announcementStore("reader", "drive");
  const initial = await b.read();
  const content = {
    items: [{ id: "notice", title: "Door", body: "East", revision: 1, published: 1 }],
    version: 1,
    more: false,
    manage: false,
  };
  let length: number | undefined;
  const watch = b.changes().subscribe({
    next: (state) => {
      length = state.data?.items.length ?? 0;
    },
  });
  await waitFor(() => expect(length).toBe(0));
  await a.commit(initial.epoch, content, false, signal);
  await waitFor(() => expect(length).toBe(1));
  await a.revoke(initial.epoch);
  await waitFor(() => expect(length).toBe(0));
  watch.unsubscribe();
  expect((await b.read()).data).toBeNull();
  await admit();
  expect(await b.commit(initial.epoch, content, false, signal)).toBe(false);
  expect((await a.read()).data).toBeNull();
  const fresh = await a.read();
  await a.commit(fresh.epoch, content, false, signal);
  expect((await b.read()).data).toMatchObject(content);
});
