import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("Quick Switcher keeps results scrollable below the search field in a short window", async ({ page }) => {
  await login(page);
  await page.setViewportSize({ width: 700, height: 150 });
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Jump to conversation" });
  const input = dialog.getByRole("textbox");
  const results = dialog.getByRole("button").filter({ hasNotText: /^$/ });
  await expect(results).toHaveCount(2);

  await expect(dialog).toBeInViewport({ ratio: 1 });
  await input.press("ArrowUp");
  await expect(results.last()).toBeInViewport({ ratio: 1 });
  await expect(input).toBeInViewport({ ratio: 1 });
  await expect(input).toBeFocused();
});

test("Quick Switcher wraps a long no-match query without horizontal scrolling", async ({ page }) => {
  await login(page);
  await page.setViewportSize({ width: 420, height: 600 });
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Jump to conversation" });
  await dialog.getByRole("textbox").fill("x".repeat(140));
  const emptyState = dialog.getByText(/^No conversations match/);
  await expect(emptyState).toBeVisible();
  expect(await emptyState.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
});

test("Quick Switcher announces only the filtered result count", async ({ page }) => {
  await login(page);
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Jump to conversation" });
  const input = dialog.getByRole("textbox");
  const status = dialog.getByRole("status");
  await expect(status).toBeAttached();
  await expect(status).toBeEmpty();
  await input.fill("Bob");
  await expect(status).toHaveText("1 conversation found.");
  await input.fill("no such conversation");
  await expect(status).toHaveText("No conversations found.");
  await input.fill("   ");
  await expect(status).toBeEmpty();
});

test("Quick Switcher can be closed from its keyboard-focusable close button", async ({ page }) => {
  await login(page);
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Jump to conversation" });
  const close = dialog.getByRole("button", { name: "Close Quick Switcher" });
  await expect(close).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.getByPlaceholder("Write an encrypted message...")).toBeHidden();
});

for (const key of ["Enter", "Space", "Escape"]) {
  test(`Quick Switcher handles ${key} on a focused result`, async ({ page }) => {
    await login(page);
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog", { name: "Jump to conversation" });
    await dialog.getByRole("textbox").fill("Sounds good");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: /Sounds good/ })).toBeFocused();
    await page.keyboard.press(key);
    await expect(dialog).toBeHidden();
    const composer = page.getByPlaceholder("Write an encrypted message...");
    if (key === "Escape") await expect(composer).toBeHidden();
    else await expect(composer).toBeVisible();
  });
}

for (const key of ["Enter", "ArrowUp", "ArrowDown", "Escape"]) {
  test(`Quick Switcher leaves composing ${key} to the input method`, async ({ page }) => {
    await login(page);
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog", { name: "Jump to conversation" });
    const input = dialog.getByRole("textbox");
    await input.fill("Sounds good");
    const allowed = await input.evaluate((element, composingKey) =>
      element.dispatchEvent(new KeyboardEvent("keydown", {
        key: composingKey, isComposing: true, bubbles: true, cancelable: true,
      })), key);
    expect(allowed).toBe(true);
    await expect(dialog).toBeVisible();
    await input.press(key === "Escape" ? "Escape" : "Enter");
    await expect(dialog).toBeHidden();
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
