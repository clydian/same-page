import HelpPage from "../routes/help-page";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it } from "vitest";

import DiagnosticsPage from "../diagnostics/diagnostics-page";
import { clearDiagnostics, recordFailure } from "../diagnostics/diagnostics";
import { AppFooter } from "./app-footer";
import { AppHeader } from "./app-header";

afterEach(clearDiagnostics);

it("opens diagnostics through help from the footer without losing the current session's records", async () => {
  render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<><AppHeader /><AppFooter /></>} />
        <Route path="/help" element={<HelpPage />} />
        <Route path="/diagnostics" element={<DiagnosticsPage />} />
      </Routes>
    </MemoryRouter>,
  );
  recordFailure({ operation: "pdf", category: "network" });
  fireEvent.click(within(screen.getByRole("contentinfo")).getByRole("link", { name: "使用手册" }));
  fireEvent.click(await screen.findByRole("link", { name: "反馈问题" }));

  const report = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "可发送给维护人员的诊断信息",
  });
  expect(JSON.parse(report.value).records).toEqual([
    expect.objectContaining({ operation: "pdf", category: "network" }),
  ]);
});

it("keeps the manual steps available when an illustration cannot load", () => {
  render(<MemoryRouter><HelpPage /></MemoryRouter>);

  const task = within(screen.getByRole("region", { name: "用选择工具改笔记" }));
  fireEvent.error(task.getByRole("img", { name: /从谱面空白处圈选/ }));

  expect(task.queryByRole("img")).not.toBeInTheDocument();
  expect(task.getByText(/拖选框旁的移动手柄/).closest("ol")?.children).toHaveLength(3);
});
