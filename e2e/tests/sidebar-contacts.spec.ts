import { test, expect } from "@playwright/test";
import { login } from "./helpers";

test.describe("sidebar contacts tab", () => {
  test("defaults to Conversations tab without horizontal contact strip and shows unread badge on tab", async ({
    page,
  }) => {
    await login(page);

    const convTab = page.locator("#sidebar-tab-conversations");
    const contactsTab = page.locator("#sidebar-tab-contacts");

    await expect(convTab).toHaveAttribute("aria-selected", "true");
    await expect(contactsTab).toHaveAttribute("aria-selected", "false");
    await expect(contactsTab).toContainText("Contacts (2)");
    await expect(convTab).toContainText("1");

    // Add Contact input must not be in Conversations view
    await expect(page.getByPlaceholder("Exact username...")).toHaveCount(0);
    // Legacy horizontal contact strip must not be rendered
    await expect(page.locator("#sidebar-panel-contacts")).toHaveCount(0);
    await expect(page.locator("#sidebar-panel-conversations")).toBeVisible();
  });

  test("switches to Contacts tab, sorts online-first alphabetically, and supports keyboard navigation", async ({
    page,
  }) => {
    await login(page);

    const convTab = page.locator("#sidebar-tab-conversations");
    const contactsTab = page.locator("#sidebar-tab-contacts");

    await convTab.focus();
    await page.keyboard.press("ArrowRight");
    await expect(contactsTab).toHaveAttribute("aria-selected", "true");
    await expect(contactsTab).toBeFocused();
    await expect(page.locator("#sidebar-panel-contacts")).toBeVisible();

    // Add two offline contacts to verify alphabetical sorting after online Bob
    const input = page.getByPlaceholder("Exact username...");
    await input.fill("zack");
    await page.getByRole("button", { name: "Add Contact" }).click();
    await expect(contactsTab).toContainText("Contacts (3)");

    await input.fill("aaron");
    await page.getByRole("button", { name: "Add Contact" }).click();
    await expect(contactsTab).toContainText("Contacts (4)");

    const contactButtons = page.locator(
      "#sidebar-panel-contacts button[title^='Chat with ']"
    );
    await expect(contactButtons).toHaveCount(4);
    const titles = await contactButtons.evaluateAll((els) =>
      els.map((el) => el.getAttribute("title") ?? "")
    );
    expect(titles).toEqual([
      "Chat with Bob (@bob)",
      "Chat with aaron (@aaron)",
      "Chat with Carol (@carol)",
      "Chat with zack (@zack)",
    ]);

    // Home / End / ArrowLeft navigation
    await contactsTab.focus();
    await page.keyboard.press("Home");
    await expect(convTab).toHaveAttribute("aria-selected", "true");
    await expect(convTab).toBeFocused();

    await page.keyboard.press("End");
    await expect(contactsTab).toHaveAttribute("aria-selected", "true");
    await expect(contactsTab).toBeFocused();

    await page.keyboard.press("ArrowLeft");
    await expect(convTab).toHaveAttribute("aria-selected", "true");
    await expect(convTab).toBeFocused();
  });

  test("maintains zero horizontal overflow at 220px sidebar width with long usernames", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem("bloop:sidebar-width", "220");
    });
    await login(page);

    await page.locator("#sidebar-tab-contacts").click();
    const input = page.getByPlaceholder("Exact username...");
    await input.fill("extremely_long_username_that_must_truncate_cleanly_at_220px");
    await page.getByRole("button", { name: "Add Contact" }).click();
    await expect(page.locator("#sidebar-tab-contacts")).toContainText("Contacts (3)");

    const overflow = await page.locator("#sidebar-panel-contacts").evaluate((panel) => {
      const scrollList = panel.querySelector(".overflow-y-auto");
      return {
        panelOverflow: panel.scrollWidth > panel.clientWidth,
        listOverflow: scrollList ? scrollList.scrollWidth > scrollList.clientWidth : false,
      };
    });

    expect(overflow.panelOverflow).toBe(false);
    expect(overflow.listOverflow).toBe(false);
  });

  test("starts a direct chat and switches to Conversations, or stays on Contacts with inline error on failure", async ({
    page,
  }) => {
    await login(page);

    const convTab = page.locator("#sidebar-tab-conversations");
    const contactsTab = page.locator("#sidebar-tab-contacts");
    await contactsTab.click();

    // Add a contact that triggers a direct-chat start failure
    const input = page.getByPlaceholder("Exact username...");
    await input.fill("failchat");
    await page.getByRole("button", { name: "Add Contact" }).click();

    await page.getByRole("button", { name: /failchat/ }).click();
    await expect(page.getByText("Unable to start direct chat.")).toBeVisible();
    await expect(contactsTab).toHaveAttribute("aria-selected", "true");

    // Start a valid direct chat with Carol while verifying concurrent clicks are disabled
    await page.evaluate(() => localStorage.setItem("e2e:startDirectDelayMs", "200"));
    await page.getByRole("button", { name: /Carol/ }).click();
    await expect(page.getByRole("button", { name: /Bob/ })).toBeDisabled();
    await expect(page.getByRole("button", { name: /Carol/ })).toBeDisabled();
    await expect(convTab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("Sounds good!").first()).toBeVisible();
  });

  test("shows empty state when zero contacts and handles add-contact errors and success", async ({
    page,
  }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Create Account" }).click();
    await page.getByPlaceholder("alice_vance").fill("freshuser");
    await page.getByPlaceholder("Alice Vance").fill("Fresh User");
    await page.getByPlaceholder("••••••••••••").fill("password123");
    await page.getByRole("button", { name: "Generate Keys & Register" }).click();

    const contactsTab = page.locator("#sidebar-tab-contacts");
    await expect(contactsTab).toContainText("Contacts (0)");
    await contactsTab.click();

    await expect(
      page.getByText("No mutual contacts yet. Add a contact by exact username above.")
    ).toBeVisible();

    const input = page.getByPlaceholder("Exact username...");
    await input.fill("nobody");
    await page.getByRole("button", { name: "Add Contact" }).click();
    await expect(page.getByText("No user found with that username.")).toBeVisible();
    await expect(input).toHaveValue("nobody");

    await input.fill("dave");
    await page.getByRole("button", { name: "Add Contact" }).click();
    await expect(input).toHaveValue("");
    await expect(contactsTab).toContainText("Contacts (1)");
    await expect(page.getByRole("button", { name: /dave/ })).toBeVisible();
  });

  test("pressing / on Contacts tab switches to Conversations and focuses filter, and privacy blur works", async ({
    page,
  }) => {
    await login(page);

    const convTab = page.locator("#sidebar-tab-conversations");
    const contactsTab = page.locator("#sidebar-tab-contacts");
    await contactsTab.click();
    await expect(contactsTab).toHaveAttribute("aria-selected", "true");

    // Focus-loss privacy blur on Contacts tab
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect(
      page.getByText("Window unfocused — content hidden for privacy")
    ).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(
      page.getByText("Window unfocused — content hidden for privacy")
    ).toHaveCount(0);

    // `/` shortcut from Contacts tab switches to Conversations and focuses filter
    await contactsTab.focus();
    await page.keyboard.press("/");
    await expect(convTab).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#sidebar-conversation-filter")).toBeFocused();
  });
});
