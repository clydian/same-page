import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it } from "vitest";
import { NavigationProvider } from "../navigation/navigation";
import { DrivePreparation } from "./drive-preparation";

it("offers sign-in independently of installation and returns to the drive", () => {
  render(<MemoryRouter><NavigationProvider><DrivePreparation joinChoirId="drive" /></NavigationProvider></MemoryRouter>);
  expect(screen.getByRole("link", { name: "登录或注册" })).toHaveAttribute("href", "/login?returnTo=%2Fchoirs%2Fdrive");
  expect(screen.getByRole("complementary")).toHaveTextContent("加入后，下次登录就能从「我的云盘」直接打开。");
});
