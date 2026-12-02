import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MessageBubble } from "./MessageBubble";
import { MessageTimeline } from "./MessageTimeline";
import { EmojiPickerPopover } from "../common/EmojiPickerPopover";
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
    poll: null,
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
    expect(html).not.toContain(">Sent<");
  });

  it("renders explicit Sent indicator on own verified persisted messages without seen receipts even when grouped", () => {
    const html = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({ seen_by: [] })}
        isOwn
        isGroupedWithNext
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(html).toContain(">Sent<");
  });

  it("does not render Sent indicator on peer messages or pending messages", () => {
    const peerHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({ sender_id: "u2", seen_by: [] })}
        isOwn={false}
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(peerHtml).not.toContain(">Sent<");

    const pendingHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({ pending: true, seen_by: [] })}
        isOwn
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(pendingHtml).not.toContain(">Sent<");
    expect(pendingHtml).toContain("Sending...");
  });

  it("renders standalone 1-3 emoji verified messages at jumbo scale only without attachment or poll", () => {
    const jumboHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({ text: "🔥💯" })}
        isOwn
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(jumboHtml).toContain("text-[2.25rem]");

    const fourEmojiHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({ text: "🔥🔥🔥🔥" })}
        isOwn
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(fourEmojiHtml).not.toContain("text-[2.25rem]");
  });

  it("renders text-only link preview card on verified messages with zero img tags and hides on verification_failed", () => {
    const preview = {
      url: "https://example.com/post",
      title: "Example Post",
      description: "Encrypted summary",
      site_name: "Example",
    };
    const verifiedHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({ text: "Read https://example.com/post", link_preview: preview })}
        isOwn
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(verifiedHtml).toContain("Example Post");
    expect(verifiedHtml).toContain("Encrypted summary");
    expect(verifiedHtml).toContain("Example");
    expect(verifiedHtml).not.toContain("<img");

    const failedHtml = renderToStaticMarkup(
      <MessageBubble
        message={makeMessage({
          status: "verification_failed",
          text: "Read https://example.com/post",
          link_preview: preview,
        })}
        isOwn
        onEdit={async () => {}}
        onRemove={async () => {}}
        onReply={() => {}}
        onTogglePin={async () => {}}
      />
    );
    expect(failedHtml).not.toContain("Example Post");
    expect(failedHtml).toContain("Verification failed — content blocked");
  });
});

describe("MessageTimeline historical jump-to-present banner", () => {
  it("renders Viewing older messages and Jump to present with new count when detached", () => {
    const html = renderToStaticMarkup(
      <MessageTimeline
        messages={[makeMessage()]}
        currentUserId="u1"
        highlightedMessageId={null}
        onEditMessage={async () => {}}
        onRemoveMessage={async () => {}}
        onReplyMessage={() => {}}
        onTogglePinMessage={async () => {}}
        onJumpToMessage={() => {}}
        isViewingHistorical
        historicalNewCount={3}
        onJumpToPresent={() => {}}
      />
    );
    expect(html).toContain("Viewing older messages");
    expect(html).toContain("3 new");
    expect(html).toContain("Jump to present");
  });

  it("does not render historical banner when anchored to present", () => {
    const html = renderToStaticMarkup(
      <MessageTimeline
        messages={[makeMessage()]}
        currentUserId="u1"
        highlightedMessageId={null}
        onEditMessage={async () => {}}
        onRemoveMessage={async () => {}}
        onReplyMessage={() => {}}
        onTogglePinMessage={async () => {}}
        onJumpToMessage={() => {}}
        isViewingHistorical={false}
        historicalNewCount={0}
        onJumpToPresent={() => {}}
      />
    );
    expect(html).not.toContain("Viewing older messages");
    expect(html).not.toContain("Jump to present");
  });
});

describe("MessageTimeline poll card rendering", () => {
  it("renders poll options, percentage bars, voter attribution, and creator/host-only Close Poll", () => {
    const pollMsg = makeMessage({
      id: "m-poll",
      sender_id: "u1",
      text: null,
      poll: {
        question: "Ship today?",
        allow_multiple: false,
        options: [
          {
            index: 0,
            label: "Yes",
            vote_count: 2,
            voted_by_me: true,
            voters: [
              { user_id: "u1", display_name: "Alice" },
              { user_id: "u2", display_name: "Bob" },
            ],
          },
          {
            index: 1,
            label: "No",
            vote_count: 0,
            voted_by_me: false,
            voters: [],
          },
        ],
        total_voters: 2,
        is_closed: false,
        closed_by_id: null,
        closed_by_display_name: null,
        closed_at: null,
      },
    });

    const creatorHtml = renderToStaticMarkup(
      <MessageTimeline
        messages={[pollMsg]}
        currentUserId="u1"
        groupHostId="u1"
        isGroup
        highlightedMessageId={null}
        onEditMessage={async () => {}}
        onRemoveMessage={async () => {}}
        onReplyMessage={() => {}}
        onTogglePinMessage={async () => {}}
        onJumpToMessage={() => {}}
        onVotePoll={async () => {}}
        onClosePoll={async () => {}}
      />
    );
    expect(creatorHtml).toContain("Ship today?");
    expect(creatorHtml).toContain("2 (100%)");
    expect(creatorHtml).toContain("You, Bob");
    expect(creatorHtml).toContain("Close Poll");
    expect(creatorHtml).not.toContain('aria-label="Edit message"');

    const memberHtml = renderToStaticMarkup(
      <MessageTimeline
        messages={[pollMsg]}
        currentUserId="u3"
        groupHostId="u1"
        isGroup
        highlightedMessageId={null}
        onEditMessage={async () => {}}
        onRemoveMessage={async () => {}}
        onReplyMessage={() => {}}
        onTogglePinMessage={async () => {}}
        onJumpToMessage={() => {}}
        onVotePoll={async () => {}}
        onClosePoll={async () => {}}
      />
    );
    expect(memberHtml).not.toContain("Close Poll");
  });

  it("renders EmojiPickerPopover with wrapped categories and overflow-x-hidden grid without w-max", () => {
    const html = renderToStaticMarkup(<EmojiPickerPopover onSelect={() => {}} />);
    expect(html).toContain("flex-wrap");
    expect(html).toContain("overflow-x-hidden");
    expect(html).toContain("grid-cols-8");
    expect(html).not.toContain("w-max");
    expect(html).not.toContain("overflow-x-auto");
  });
});
