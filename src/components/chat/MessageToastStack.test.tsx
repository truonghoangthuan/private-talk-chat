import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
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
