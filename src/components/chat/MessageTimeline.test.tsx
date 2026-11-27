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

it("gives the earlier-history button a themed keyboard focus outline", () => {
  const markup = renderToStaticMarkup(
    <MessageTimeline
      messages={[{
        id: "message", conversation_id: "chat", sender_id: "sender",
        sender_username: "alex", sender_display_name: "Alex", sender_avatar_url: null,
        epoch: 1, status: "verified", text: "Hello", attachment: null, reply_to: null,
        is_pinned: false, pinned_at: null, pinned_by_display_name: null,
        is_edited: false, edited_at: null, is_removed: false, removed_at: null,
        created_at: "2026-11-23T00:00:00Z", seen_by: [], reactions: [],
      }]}
      currentUserId="viewer"
      highlightedMessageId={null}
      hasMoreHistory
      onLoadEarlier={() => {}}
      onEditMessage={async () => {}}
      onRemoveMessage={async () => {}}
      onReplyMessage={() => {}}
      onTogglePinMessage={async () => {}}
      onJumpToMessage={() => {}}
    />,
  );
  const button = markup.match(/<button\b[^>]*>(?:(?!<\/button>)[\s\S])*?Load earlier messages<\/button>/)?.[0];
  expect(button).toContain("focus-visible:outline-2");
  expect(button).toContain("focus-visible:outline-[var(--text-primary)]");
});

it.each([
  [1, "1 new message"],
  [3, "3 new messages"],
])("names the jump action while preserving the visible count (%i)", (count, label) => {
  const markup = renderToStaticMarkup(<NewMessageJumpButton count={count} onClick={() => {}} />);

  expect(markup).toContain(`${label}</button>`);
  expect(markup).toContain(`aria-label="${label}, jump to latest"`);
});

it("does not render epoch dividers when messages span multiple epochs", () => {
  const baseMessage = {
    conversation_id: "chat", sender_id: "sender",
    sender_username: "alex", sender_display_name: "Alex", sender_avatar_url: null,
    status: "verified" as const, attachment: null, reply_to: null,
    is_pinned: false, pinned_at: null, pinned_by_display_name: null,
    is_edited: false, edited_at: null, is_removed: false, removed_at: null,
    seen_by: [],
    reactions: [],
  };
  const markup = renderToStaticMarkup(
    <MessageTimeline
      messages={[
        { ...baseMessage, id: "m1", epoch: 1, text: "Before rotation", created_at: "2026-11-23T00:00:00Z" },
        { ...baseMessage, id: "m2", epoch: 2, text: "After rotation", created_at: "2026-11-23T00:00:10Z" },
      ]}
      currentUserId="viewer"
      highlightedMessageId={null}
      onEditMessage={async () => {}}
      onRemoveMessage={async () => {}}
      onReplyMessage={() => {}}
      onTogglePinMessage={async () => {}}
      onJumpToMessage={() => {}}
    />,
  );

  expect(markup).toContain("Before rotation");
  expect(markup).toContain("After rotation");
  expect(markup).not.toContain("Key rotated");
  expect(markup).not.toContain("Epoch 2");
});

it("renders calendar date dividers and select-text message content", () => {
  const markup = renderToStaticMarkup(
    <MessageTimeline
      messages={[{
        id: "m1", conversation_id: "chat", sender_id: "sender",
        sender_username: "alex", sender_display_name: "Alex", sender_avatar_url: null,
        epoch: 1, status: "verified", text: "Copyable word", attachment: null, reply_to: null,
        is_pinned: false, pinned_at: null, pinned_by_display_name: null,
        is_edited: false, edited_at: null, is_removed: false, removed_at: null,
        created_at: "2026-11-23T00:00:00Z", seen_by: [], reactions: [],
      }]}
      currentUserId="viewer"
      highlightedMessageId={null}
      onEditMessage={async () => {}}
      onRemoveMessage={async () => {}}
      onReplyMessage={() => {}}
      onTogglePinMessage={async () => {}}
      onJumpToMessage={() => {}}
    />,
  );
  expect(markup).toContain("select-text");
});
