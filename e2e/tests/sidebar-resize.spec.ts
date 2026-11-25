import { expect, test } from "@playwright/test";
import { login } from "./helpers";

test("resizes the conversation sidebar from the keyboard and remembers its width", async ({ page }) => {
  await login(page);
  const divider = page.getByRole("separator", { name: "Resize sidebar" });
  await divider.focus();
  await expect(divider).toBeFocused();
  const sidebar = page.locator("aside").filter({ has: page.getByRole("tabpanel", { name: /Conversations/ }) });
  await expect(divider).toHaveAttribute("aria-valuenow", "280");
  await page.keyboard.press("ArrowRight");
  await expect(sidebar).toHaveCSS("width", "296px");
  await page.keyboard.press("ArrowLeft");
  await expect(sidebar).toHaveCSS("width", "280px");
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowLeft");
  await expect(divider).toHaveAttribute("aria-valuenow", "220");
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowRight");
  await expect(divider).toHaveAttribute("aria-valuenow", "480");
  await login(page);
  await expect(sidebar).toHaveCSS("width", "480px");
});

test("the sidebar divider still works with a mouse drag", async ({ page }) => {
  await login(page);
  const divider = page.getByRole("separator", { name: "Resize sidebar" });
  await divider.hover();
  const box = await divider.boundingBox();
  if (!box) throw new Error("Sidebar divider is not visible");
  await page.mouse.down();
  await page.mouse.move(box.x + 40, box.y + box.height / 2);
  await page.mouse.up();
  await expect(divider).toHaveAttribute("aria-valuenow", "320");
});
