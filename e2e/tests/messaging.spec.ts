import { test, expect } from "@playwright/test";
import { login, conversationRow } from "./helpers";

test.describe("messaging", () => {
  test("selecting a conversation loads its message history", async ({ page }) => {
    await login(page);
    await conversationRow(page, "Hey, are we still on for tomorrow").click();
    await expect(page.getByText("Hey Alice!")).toBeVisible();
    await expect(
      page.getByText("Hey, are we still on for tomorrow?").first(),
    ).toBeVisible();
  });

  test("sending a message appends it to the timeline immediately", async ({
    page,
  }) => {
    await login(page);
    await conversationRow(page, "Hey, are we still on for tomorrow").click();

    const composer = page.getByPlaceholder("Write an encrypted message...");
    await composer.fill("See you at 6pm!");
    await page.getByRole("button", { name: "Send encrypted message" }).click();

    await expect(page.locator('[id^="msg-"]').getByText("See you at 6pm!")).toBeVisible();
    // Composer clears after a successful send.
    await expect(composer).toHaveValue("");
  });

  test("search jumps honor reduced motion without changing default scrolling", async ({ page }) => {
    await page.addInitScript(() => {
      const scrollIntoView = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (options) {
        if (this.id.startsWith("msg-") && typeof options === "object") {
          this.setAttribute("data-test-scroll-behavior", options.behavior ?? "auto");
        }
        scrollIntoView.call(this, options);
      };
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await login(page);
    await conversationRow(page, "Hey, are we still on for tomorrow").click();
    await expect(page.getByText("Hey Alice!")).toBeVisible();
    await page.keyboard.press("Control+f");
    const search = page.getByRole("textbox", { name: "Search in conversation" });
    await search.fill("Hey Alice");
    await expect(page.locator('[data-test-scroll-behavior="auto"]')).toContainText("Hey Alice!");

    await page.emulateMedia({ reducedMotion: "no-preference" });
    await search.fill("still on for tomorrow");
    await expect(page.locator('[data-test-scroll-behavior="smooth"]')).toContainText("still on for tomorrow");
  });

  test("clearing search removes highlights and returns focus without closing it", async ({ page }) => {
    await login(page);
    await conversationRow(page, "Hey, are we still on for tomorrow").click();
    await expect(page.getByText("Hey Alice!")).toBeVisible();
    await page.keyboard.press("Control+f");

    const search = page.getByRole("textbox", { name: "Search in conversation" });
    const clear = page.getByRole("button", { name: "Clear search query" });
    await expect(clear).toHaveCount(0);
    await search.fill("Hey");
    await expect(page.locator("mark").first()).toBeVisible();
    await clear.click({ timeout: 3000 });
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();
    await expect(page.locator("mark")).toHaveCount(0);
    await expect(clear).toHaveCount(0);
    await expect(page.getByTitle("Next match")).toBeDisabled();
  });

  test("conversation search leaves IME candidate keys to the input method", async ({ page }) => {
    await login(page);
    await conversationRow(page, "Hey, are we still on for tomorrow").click();
    await expect(page.getByText("Hey Alice!")).toBeVisible();
    await page.keyboard.press("Control+f");
    const search = page.getByRole("textbox", { name: "Search in conversation" });
    await search.fill("Hey");
    const status = page.getByRole("status").filter({ hasText: "of 2" });
    await expect(status).toHaveText("1 of 2");

    for (const key of ["Enter", "ArrowUp", "ArrowDown", "Escape"]) {
      const accepted = await search.evaluate((input, key) => input.dispatchEvent(
        new KeyboardEvent("keydown", { key, isComposing: true, bubbles: true, cancelable: true }),
      ), key);
      expect(accepted, `IME should receive ${key}`).toBe(true);
      await expect(status).toHaveText("1 of 2");
    }

    await search.press("Enter");
    await expect(status).toHaveText("2 of 2");
    await search.press("Escape");
    await expect(search).toHaveCount(0);
  });

  test("conversation search enables navigation only for multiple matches", async ({ page }) => {
    await login(page);
    await conversationRow(page, "Hey, are we still on for tomorrow").click();
    await expect(page.getByText("Hey Alice!")).toBeVisible();
    await page.keyboard.press("Control+f");
    const search = page.getByRole("textbox", { name: "Search in conversation" });
    const previous = page.getByTitle("Previous match");
    const next = page.getByTitle("Next match");

    await search.fill("Hey Alice!");
    await expect(page.getByRole("status").filter({ hasText: "1 of 1" })).toBeVisible();
    await expect(previous).toBeDisabled();
    await expect(next).toBeDisabled();

    await search.fill("Hey");
    await expect(previous).toBeEnabled();
    await next.click();
    await expect(page.getByRole("status").filter({ hasText: "2 of 2" })).toBeVisible();
  });

  test("Escape closes conversation search from a focused result control", async ({ page }) => {
    await login(page);
    await conversationRow(page, "Hey, are we still on for tomorrow").click();
    await expect(page.getByText("Hey Alice!")).toBeVisible();
    await page.keyboard.press("Control+f");
    const search = page.getByRole("textbox", { name: "Search in conversation" });
    await search.fill("Hey");
    await expect(page.locator("mark").first()).toBeVisible();

    const next = page.getByTitle("Next match");
    await next.focus();
    await expect(next).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(search).toHaveCount(0);
    await expect(page.locator("mark")).toHaveCount(0);
  });

  test("the pinned filter stays editable after unpinning its only match", async ({ page }) => {
    await login(page);
    await conversationRow(page, "Hey, are we still on for tomorrow").click();
    await page.getByText("Hey Alice!", { exact: true }).hover();
    await page.getByTitle("Pin message", { exact: true }).first().click();
    await page.getByTitle("Unpin message", { exact: true }).first().waitFor();
    await page.getByTitle("Pin message", { exact: true }).first().click();
    await expect(page.getByTitle("Unpin message", { exact: true })).toHaveCount(2);
    await page.getByRole("tab", { name: /^Pinned/ }).click();

    const filter = page.getByRole("textbox", { name: "Filter pinned messages" });
    await filter.fill("Hey Alice!");
    await expect(page.getByRole("button", { name: "Unpin", exact: true })).toHaveCount(1);
    await page.getByRole("button", { name: "Unpin", exact: true }).click();
    await expect(page.getByText('No pinned messages match "Hey Alice!".')).toBeVisible();
    await expect(filter).toBeVisible();
    await page.setViewportSize({ width: 720, height: 600 });
    const longQuery = "noMatch".repeat(30);
    await filter.fill(longQuery);
    const emptyState = page.getByText(`No pinned messages match "${longQuery}".`, { exact: true });
    await expect(emptyState).toBeVisible();
    await expect.poll(() => emptyState.evaluate((element) =>
      element.scrollWidth - element.clientWidth,
    )).toBe(0);

    await filter.clear();
    await expect(page.getByRole("button", { name: "Jump to message" })).toHaveCount(1);
  });

  test("switching conversations loads the other conversation's history", async ({
    page,
  }) => {
    await login(page);
    await conversationRow(page, "Hey, are we still on for tomorrow").click();
    await expect(page.getByText("Hey Alice!")).toBeVisible();

    await conversationRow(page, "Sounds good").click();
    await expect(page.getByText("Sounds good!").first()).toBeVisible();
    await expect(page.getByText("Hey Alice!")).not.toBeVisible();
  });
});
