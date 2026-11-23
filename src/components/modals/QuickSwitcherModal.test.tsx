import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { QuickSwitcherModal } from "./QuickSwitcherModal";

it("explains when there are no conversations to switch to", () => {
  const markup = renderToStaticMarkup(
    <QuickSwitcherModal
      conversations={[]}
      currentUserId="demo"
      pinnedConversationIds={[]}
      onSelectConversation={() => {}}
      onClose={() => {}}
    />
  );

  expect(markup).toContain("No conversations yet.");
  expect(markup).not.toContain("No conversations match");
});
