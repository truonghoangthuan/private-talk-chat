import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PinnedMessagesView } from "./PinnedMessagesView";
import { formatPinnedTimestamp } from "../../lib/formatting";

describe("PinnedMessagesView", () => {
  it("formats pinned message timestamp using use24Hour", () => {
    const createdAt = "2026-11-26T16:45:00.000Z";
    const expected24 = formatPinnedTimestamp(createdAt, true);
    const html = renderToStaticMarkup(
      <PinnedMessagesView
        pinnedMessages={[
          {
            conversation_id: "c1",
            message_id: "m1",
            pinned_by_id: "u1",
            pinned_by_display_name: "Alice",
            pinned_at: createdAt,
            message: {
              id: "m1",
              conversation_id: "c1",
              sender_id: "u1",
              sender_username: "alice",
              sender_display_name: "Alice",
              sender_avatar_url: null,
              epoch: 1,
              status: "verified",
              text: "Pinned note",
              attachment: null,
              reply_to: null,
              is_forwarded: false,
              is_pinned: true,
              pinned_at: createdAt,
              pinned_by_display_name: "Alice",
              is_edited: false,
              edited_at: null,
              is_removed: false,
              removed_at: null,
              created_at: createdAt,
              seen_by: [],
              reactions: [],
              poll: null,
            },
          },
        ]}
        currentUserId="u1"
        use24Hour
        onJumpToMessage={() => {}}
        onUnpinMessage={async () => {}}
      />
    );
    expect(html).toContain(expected24);
  });
});
