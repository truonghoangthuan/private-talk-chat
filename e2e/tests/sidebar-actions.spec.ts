import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("reveals conversation actions when focus tabs into a row", async ({ page }) => {
  await login(page);
  await page.mouse.move(0, 0);
  const sidebar = page.getByRole("tabpanel", { name: /Conversations/ });
  await sidebar.getByRole("textbox", { name: "Filter conversations" }).fill("Carol");
  const mute = sidebar.getByRole("button", { name: "Mute conversation", exact: true });
  const markUnread = sidebar.getByRole("button", { name: "Mark as unread", exact: true });
  const pin = sidebar.getByRole("button", { name: "Pin conversation to top", exact: true });
  await expect(mute).toHaveCSS("opacity", "0");
  await sidebar.getByRole("button", { name: "Mark all conversations as read" }).focus();
  await page.keyboard.press("Tab");
  await expect(sidebar.getByRole("button", { name: /Carol/ })).toBeFocused();
  for (const action of [mute, markUnread, pin]) {
    await expect(action).toHaveCSS("opacity", "1");
  }
});
