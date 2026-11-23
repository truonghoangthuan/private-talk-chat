import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { PinnedMessagesView } from "./PinnedMessagesView";

it("allows long attribution to wrap separately from the pinned-message actions", () => {
  const name = "LongDisplayName".repeat(8);
  const timestamp = "2026-11-22T12:00:00Z";
  const markup = renderToStaticMarkup(
    <PinnedMessagesView
      currentUserId="demo"
      onJumpToMessage={() => {}}
      onUnpinMessage={async () => {}}
      pinnedMessages={[{
        conversation_id: "chat", message_id: "message", pinned_by_id: "demo",
        pinned_by_display_name: name, pinned_at: timestamp,
        message: {
          id: "message", conversation_id: "chat", sender_id: "demo",
          sender_username: "demo", sender_display_name: name, sender_avatar_url: null,
          epoch: 1, status: "verified", text: "Example pin", attachment: null, reply_to: null,
          is_pinned: true, pinned_at: timestamp, pinned_by_display_name: name,
          is_edited: false, edited_at: null, is_removed: false, removed_at: null,
          created_at: timestamp, seen_by: [],
        },
      }]}
    />
  );

  expect(markup).toContain(`class="[overflow-wrap:anywhere]">Pinned by ${name}`);
  expect(markup).toMatch(/class="flex flex-wrap items-center gap-1\.5"><button[^>]*>Jump to message/);
});
