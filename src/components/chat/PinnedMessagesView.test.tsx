import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PinnedMessageBanner } from "./PinnedMessageBanner";
import { PinnedMessagesView } from "./PinnedMessagesView";
import { formatPinnedTimestamp } from "../../lib/formatting";
import type { PinnedMessageDto } from "../../lib/types";

function makePin(
  id: string,
  pinnedAt: string,
  overrides: Partial<PinnedMessageDto["message"]> = {}
): PinnedMessageDto {
  return {
    conversation_id: "c1",
    message_id: id,
    pinned_by_id: "u1",
    pinned_by_display_name: "Alice",
    pinned_at: pinnedAt,
    message: {
      id,
      conversation_id: "c1",
      sender_id: "u1",
      sender_username: "alice",
      sender_display_name: "Alice",
      sender_avatar_url: null,
      epoch: 1,
      status: "verified",
      text: `Pin ${id}`,
      attachment: null,
      reply_to: null,
      is_forwarded: false,
      is_pinned: true,
      pinned_at: pinnedAt,
      pinned_by_display_name: "Alice",
      is_edited: false,
      edited_at: null,
      is_removed: false,
      removed_at: null,
      created_at: pinnedAt,
      seen_by: [],
      reactions: [],
      poll: null,
      ...overrides,
    },
  };
}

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

describe("PinnedMessageBanner", () => {
  it("renders newest verified pin first with N of M badge and view-all button", () => {
    const html = renderToStaticMarkup(
      <PinnedMessageBanner
        conversationId="c1"
        pinnedMessages={[
          makePin("m1", "2026-11-30T10:00:00Z", { text: "Older pin", sender_display_name: "Bob" }),
          makePin("m2", "2026-11-30T11:00:00Z", { text: "Newest pin", sender_display_name: "Alice" }),
        ]}
        onJumpToMessage={() => {}}
        onOpenAllPins={() => {}}
      />
    );
    expect(html).toContain("Alice:");
    expect(html).toContain("Newest pin");
    expect(html).toContain("1 of 2");
    expect(html).toContain('aria-label="View all pinned messages"');
  });

  it("excludes removed and unverified pins and hides when zero valid pins remain", () => {
    const filteredHtml = renderToStaticMarkup(
      <PinnedMessageBanner
        conversationId="c1"
        pinnedMessages={[
          makePin("m1", "2026-11-30T11:00:00Z", { is_removed: true, text: "Removed" }),
          makePin("m2", "2026-11-30T12:00:00Z", { status: "verification_failed", text: "Bad" }),
          makePin("m3", "2026-11-30T10:00:00Z", { text: "Only valid" }),
        ]}
        onJumpToMessage={() => {}}
        onOpenAllPins={() => {}}
      />
    );
    expect(filteredHtml).toContain("Only valid");
    expect(filteredHtml).not.toContain("1 of ");

    const emptyHtml = renderToStaticMarkup(
      <PinnedMessageBanner
        conversationId="c1"
        pinnedMessages={[
          makePin("m1", "2026-11-30T11:00:00Z", { is_removed: true }),
          makePin("m2", "2026-11-30T12:00:00Z", { status: "verification_failed" }),
        ]}
        onJumpToMessage={() => {}}
        onOpenAllPins={() => {}}
      />
    );
    expect(emptyHtml).toBe("");
  });
});

describe("PinnedMessagesView nicknames", () => {
  it("resolves contactNicknames for sender and pinned-by labels", () => {
    const html = renderToStaticMarkup(
      <PinnedMessagesView
        pinnedMessages={[
          {
            conversation_id: "c1",
            message_id: "m1",
            pinned_by_id: "u2",
            pinned_by_display_name: "Original Bob",
            pinned_at: "2026-11-26T16:45:00.000Z",
            message: {
              id: "m1",
              conversation_id: "c1",
              sender_id: "u2",
              sender_username: "bob",
              sender_display_name: "Original Bob",
              sender_avatar_url: null,
              epoch: 1,
              status: "verified",
              text: "Pinned note",
              attachment: null,
              reply_to: null,
              is_forwarded: false,
              is_pinned: true,
              pinned_at: "2026-11-26T16:45:00.000Z",
              pinned_by_display_name: "Original Bob",
              is_edited: false,
              edited_at: null,
              is_removed: false,
              removed_at: null,
              created_at: "2026-11-26T16:45:00.000Z",
              seen_by: [],
              reactions: [],
              poll: null,
            },
          },
        ]}
        currentUserId="u1"
        contactNicknames={{ u2: "Bob (Ops)" }}
        onJumpToMessage={() => {}}
        onUnpinMessage={async () => {}}
      />
    );
    expect(html).toContain("Pinned by Bob (Ops)");
    expect(html).not.toContain("Original Bob");
  });

  it("blocks unverified, removed, and expired pins and renders file attachments as safe file cards", () => {
    const html = renderToStaticMarkup(
      <PinnedMessagesView
        pinnedMessages={[
          makePin("m-removed", "2026-11-30T10:00:00Z", {
            is_removed: true,
            text: "Secret removed text",
          }),
          makePin("m-expired", "2026-11-30T10:01:00Z", {
            expires_at: "2020-01-01T00:00:00Z",
            text: "Secret expired text",
          }),
          makePin("m-bad", "2026-11-30T10:02:00Z", {
            status: "verification_failed",
            text: "Secret tampered text",
          }),
          makePin("m-file", "2026-11-30T10:03:00Z", {
            text: null,
            attachment: {
              file_name: "audit-report.pdf",
              mime_type: "application/pdf",
              size_bytes: 2048,
              kind: "file",
              is_executable: false,
              is_spoiler: false,
              width: null,
              height: null,
              media_url: "privatetalk-media://localhost/c1/m-file",
            },
          }),
        ]}
        currentUserId="u1"
        onJumpToMessage={() => {}}
        onUnpinMessage={async () => {}}
      />
    );
    expect(html).not.toContain("Secret removed text");
    expect(html).not.toContain("Secret expired text");
    expect(html).not.toContain("Secret tampered text");
    expect(html).toContain("Message removed — pinned content hidden.");
    expect(html).toContain("Disappearing message expired — content hidden.");
    expect(html).toContain("Verification failed — pinned content blocked.");
    expect(html).toContain("audit-report.pdf");
    expect(html).toContain("Save");
    expect(html).not.toContain("privatetalk-media://");
  });

  it("excludes expired pins from PinnedMessageBanner", () => {
    const html = renderToStaticMarkup(
      <PinnedMessageBanner
        conversationId="c1"
        pinnedMessages={[
          makePin("m-expired", "2026-11-30T10:01:00Z", {
            expires_at: "2020-01-01T00:00:00Z",
            text: "Secret expired text",
          }),
        ]}
        onJumpToMessage={() => {}}
        onOpenAllPins={() => {}}
      />
    );
    expect(html).toBe("");
  });

  it("renders filter input with pr-8 clear room and accessible label", () => {
    const html = renderToStaticMarkup(
      <PinnedMessagesView
        pinnedMessages={[
          makePin("m1", "2026-11-30T10:00:00Z", { text: "Pinned note 1" }),
          makePin("m2", "2026-11-30T11:00:00Z", { text: "Pinned note 2" }),
        ]}
        currentUserId="u1"
        onJumpToMessage={() => {}}
        onUnpinMessage={async () => {}}
      />
    );
    const input = html.match(/<input\b[^>]*aria-label="Filter pinned messages"[^>]*>/)?.[0] ?? "";
    expect(input).toContain("pr-8");
  });
});
