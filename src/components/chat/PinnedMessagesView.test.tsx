import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { PinnedMessageDto } from "../../lib/types";
import { PinnedMessagesView } from "./PinnedMessagesView";

function pin(id: string, name: string): PinnedMessageDto {
  const timestamp = "2026-11-22T12:00:00Z";
  return {
    conversation_id: "chat", message_id: id, pinned_by_id: "demo",
    pinned_by_display_name: name, pinned_at: timestamp,
    message: {
      id, conversation_id: "chat", sender_id: "demo",
      sender_username: "demo", sender_display_name: name, sender_avatar_url: null,
      epoch: 1, status: "verified", text: "Example pin", attachment: null, reply_to: null,
      is_pinned: true, pinned_at: timestamp, pinned_by_display_name: name,
      is_edited: false, edited_at: null, is_removed: false, removed_at: null,
      created_at: timestamp, seen_by: [], reactions: [],
    },
  };
}

function renderPins(pinnedMessages: PinnedMessageDto[]) {
  return renderToStaticMarkup(
    <PinnedMessagesView
      currentUserId="demo"
      onJumpToMessage={() => {}}
      onUnpinMessage={async () => {}}
      pinnedMessages={pinnedMessages}
    />
  );
}

it("allows long attribution to wrap separately from the pinned-message actions", () => {
  const name = "LongDisplayName".repeat(8);
  const markup = renderPins([pin("message", name)]);
  expect(markup).toContain(`class="[overflow-wrap:anywhere]">Pinned by ${name}`);
  expect(markup).toMatch(/class="flex flex-wrap items-center gap-1\.5"><button[^>]*>Jump to message/);
});

it("renders a live result count alongside the pinned-message filter", () => {
  const markup = renderPins([pin("first", "Demo"), pin("second", "Demo")]);

  expect(markup).toContain('aria-label="Filter pinned messages"');
  expect(markup).toMatch(/<[^>]+role="status"[^>]*>2 pinned messages<\//);
});

it("allows substring text selection on pinned message content", () => {
  const markup = renderPins([pin("1", "Alex")]);
  expect(markup).toContain("select-text");
});
