import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { QuickSwitcherModal } from "./QuickSwitcherModal";

function renderEmptySwitcher() {
  return renderToStaticMarkup(
    <QuickSwitcherModal
      conversations={[]}
      currentUserId="demo"
      pinnedConversationIds={[]}
      onSelectConversation={() => {}}
      onClose={() => {}}
    />
  );
}

it("explains when there are no conversations to switch to", () => {
  const markup = renderEmptySwitcher();
  expect(markup).toContain("No conversations yet.");
  expect(markup).not.toContain("No conversations match");
});

it("mounts an empty status before the user starts filtering", () => {
  expect(renderEmptySwitcher()).toMatch(/<span[^>]*role="status"[^>]*><\/span>/);
});

it("offers a named close button even without conversation results", () => {
  expect(renderEmptySwitcher()).toMatch(/<button\b[^>]*type="button"[^>]*aria-label="Close Quick Switcher"/);
});
