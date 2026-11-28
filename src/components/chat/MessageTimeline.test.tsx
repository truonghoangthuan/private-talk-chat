import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MessageBubble } from "./MessageBubble";
import { formatClockTime } from "../../lib/formatting";
import type { MessageDto } from "../../lib/types";

function makeMessage(overrides: Partial<MessageDto> = {}): MessageDto {
  return {
    id: "m1",
    conversation_id: "c1",
    sender_id: "u1",
    sender_username: "alice",
    sender_display_name: "Alice",
    sender_avatar_url: null,
    epoch: 1,
    status: "verified",
    text: "Hello world",
    attachment: null,
    reply_to: null,
    is_forwarded: false,
    is_pinned: false,
    pinned_at: null,
    pinned_by_display_name: null,
    is_edited: false,
    edited_at: null,
    is_removed: false,
    removed_at: null,
    created_at: "2026-11-26T15:05:00.000Z",
    seen_by: [],
    reactions: [],
    ...overrides,
  };
}

describe("MessageBubble timeline polish", () => {
  it("always renders Edited label even when isGroupedWithNext is true", () => {
    const html = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({ is_edited: true })}
        isOwn
        isGroupedWithNext
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(html).toContain("Edited");
    expect(html).toContain("timeline-message-row");
  });

  it("formats seen-receipt tooltip with 24-hour time when use24Hour is true", () => {
    const seenAt = "2026-11-26T16:30:00.000Z";
    const expectedTime = formatClockTime(seenAt, true);
    const html = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({
          seen_by: [
            {
              user_id: "u2",
              username: "bob",
              display_name: "Bob",
              avatar_url: null,
              seen_at: seenAt,
            },
          ],
        })}
        isOwn
        use24Hour
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(html).toContain(`Seen by Bob • ${expectedTime}`);
  });
});
