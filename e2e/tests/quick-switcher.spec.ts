import { expect, test } from "@playwright/test";
import { login } from "./helpers";

for (const key of ["Enter", "Space", "Escape"]) {
  test(`Quick Switcher handles ${key} on a focused result`, async ({ page }) => {
    await login(page);
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog", { name: "Jump to conversation" });
    await dialog.getByRole("textbox").fill("Sounds good");
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: /Sounds good/ })).toBeFocused();
    await page.keyboard.press(key);
    await expect(dialog).toBeHidden();
    const composer = page.getByPlaceholder("Write an encrypted message...");
    if (key === "Escape") await expect(composer).toBeHidden();
    else await expect(composer).toBeVisible();
  });
}

test("Quick Switcher opens a result only on a completed primary click", async ({ page }) => {
  await login(page);
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Jump to conversation" });
  const result = dialog.getByRole("button", { name: /Sounds good/ });
  await result.click({ button: "right" });
  await expect(dialog).toBeVisible();
  await result.hover();
  await page.mouse.down();
  await expect(dialog).toBeVisible();
  await page.mouse.up();
  await expect(dialog).toBeHidden();
  await expect(page.getByPlaceholder("Write an encrypted message...")).toBeVisible();
});
