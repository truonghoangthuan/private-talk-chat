import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MessageTimeline, NewMessageJumpButton } from "./MessageTimeline";

it("makes the message history scroll container a named keyboard tab stop", () => {
  const markup = renderToStaticMarkup(
    <MessageTimeline
      messages={[]}
      currentUserId="viewer"
      highlightedMessageId={null}
      onEditMessage={async () => {}}
      onRemoveMessage={async () => {}}
      onReplyMessage={() => {}}
      onTogglePinMessage={async () => {}}
      onJumpToMessage={() => {}}
    />,
  );
  const scrollContainer = markup.match(/<div[^>]*class="[^"]*overflow-y-auto[^"]*"[^>]*>/)?.[0];

  expect(scrollContainer).toContain('role="region"');
  expect(scrollContainer).toContain('aria-label="Message history"');
  expect(scrollContainer).toContain('tabindex="0"');
});

it.each([
  [false, ""],
  [true, "Loading earlier messages…"],
] as const)("keeps a pagination status mounted when loading is %s", (loadingEarlier, status) => {
  const markup = renderToStaticMarkup(
    <MessageTimeline
      messages={[]}
      currentUserId="viewer"
      highlightedMessageId={null}
      loadingEarlier={loadingEarlier}
      onEditMessage={async () => {}}
      onRemoveMessage={async () => {}}
      onReplyMessage={() => {}}
      onTogglePinMessage={async () => {}}
      onJumpToMessage={() => {}}
    />,
  );
  expect(markup).toContain(`<div class="sr-only" role="status">${status}</div>`);
});

it.each([
  [1, "1 new message"],
  [3, "3 new messages"],
])("names the jump action while preserving the visible count (%i)", (count, label) => {
  const markup = renderToStaticMarkup(<NewMessageJumpButton count={count} onClick={() => {}} />);

  expect(markup).toContain(`${label}</button>`);
  expect(markup).toContain(`aria-label="${label}, jump to latest"`);
});
