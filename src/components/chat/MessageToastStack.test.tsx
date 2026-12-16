import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { clampFloatingTopBelowTitlebar } from "../common/ContextMenu";
import { MessageToastStack } from "./MessageToastStack";

function renderToast() {
  return renderToStaticMarkup(
    <MessageToastStack
      toasts={[{
        id: "toast-1",
        conversationId: "chat-1",
        conversationTitle: "Design",
        senderDisplayName: "Sam",
        preview: "Hello",
      }]}
      onOpenConversation={() => {}}
      onDismiss={() => {}}
    />,
  );
}

it("caps the toast stack width to leave room for both gutters", () => {
  expect(renderToast()).toMatch(/^<div class="[^"]*\bmax-w-\[calc\(100%-2rem\)\]/);
});

it("renders open and dismiss as separate native buttons", () => {
  const markup = renderToast();
  expect(markup.match(/<button\b|<\/button>/g)).toEqual([
    "<button", "</button>", "<button", "</button>",
  ]);
  expect(markup).toMatch(/<button[^>]+aria-label="Dismiss notification"/);
});

it("positions toast stack below the h-8 Titlebar (top-11) and clamps context menus below 2rem + pad", () => {
  expect(renderToast()).toContain("fixed top-11 right-4 z-40");
  // At 100% zoom (16px rem -> 32px titlebar + 8px pad = 40px min top)
  expect(clampFloatingTopBelowTitlebar(10, 180, 800, 16, 8)).toBe(40);
  // At 150% zoom (24px rem -> 48px titlebar + 8px pad = 56px min top)
  expect(clampFloatingTopBelowTitlebar(10, 180, 800, 24, 8)).toBe(56);
});
