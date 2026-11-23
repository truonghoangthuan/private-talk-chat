import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MessageComposer } from "./MessageComposer";

it("gives the message textbox an explicit label without replacing its placeholder", () => {
  const markup = renderToStaticMarkup(
    <MessageComposer
      replyingTo={null}
      onCancelReply={() => {}}
      onSend={async () => {}}
      onTypingChange={() => {}}
    />,
  );
  const textbox = markup.match(/<textarea\b[^>]*>/)?.[0];

  expect(textbox).toContain('aria-label="Write an encrypted message"');
  expect(textbox).toContain('placeholder="Write an encrypted message..."');
});

it("exposes the emoji picker trigger as initially collapsed", () => {
  const markup = renderToStaticMarkup(
    <MessageComposer
      replyingTo={null}
      onCancelReply={() => {}}
      onSend={async () => {}}
      onTypingChange={() => {}}
    />,
  );
  const trigger = markup.match(/<button\b[^>]*title="Insert emoji"[^>]*>/)?.[0];

  expect(trigger).toContain('aria-expanded="false"');
  expect(trigger).toContain('aria-label="Insert emoji"');
});
