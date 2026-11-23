import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MessageToastStack } from "./MessageToastStack";

it("renders open and dismiss as separate native buttons", () => {
  const markup = renderToStaticMarkup(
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

  expect(markup.match(/<button\b|<\/button>/g)).toEqual([
    "<button", "</button>", "<button", "</button>",
  ]);
  expect(markup).toMatch(/<button[^>]+aria-label="Dismiss notification"/);
});
