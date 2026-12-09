import { describe, expect, it } from "vitest";
import type { ConversationDto, MessageDto, SavedBookmarkDto } from "../lib/types";
import {
  applyMessageUpsertToConversations,
  applyAttentionUpsertToConversations,
} from "../lib/conversations";
import {
  applyReadReceiptsBatch,
  upsertMessageWithReplySync,
} from "../lib/timeline";
import { ConversationViewCache } from "./useConversationMessages";
import { shouldAutoMarkIncomingSeen } from "./useRealtimeEvents";

function makeMsg(overrides: Partial<MessageDto> = {}): MessageDto {
  return {
    id: "m-1",
    conversation_id: "c-1",
    sender_id: "u-1",
    sender_username: "alice",
    sender_display_name: "Alice",
    sender_avatar_url: null,
    epoch: 1,
    reply_to: null,
    system_notice: null,
    text: "hello",
    attachment: null,
    is_forwarded: false,
    is_edited: false,
    edited_at: null,
    is_removed: false,
    removed_at: null,
    is_pinned: false,
    pinned_at: null,
    pinned_by_display_name: null,
    created_at: "2026-12-04T00:00:00Z",
    expires_at: null,
    status: "verified",
    seen_by: [],
    reactions: [],
    poll: null,
    ...overrides,
  };
}

function makeConv(overrides: Partial<ConversationDto> = {}): ConversationDto {
  return {
    id: "c-1",
    is_group: false,
    name: null,
    avatar_url: null,
    topic: null,
    host_id: null,
    current_epoch: 1,
    needs_rekey: false,
    channel_fingerprint: null,
    members: [],
    latest_preview: "hello",
    latest_timestamp: "2026-12-04T00:00:00Z",
    unread_count: 0,
    is_self: false,
    unread_attention_message_ids: [],
    disappearing_ttl_seconds: null,
    updated_at: "2026-12-04T00:00:00Z",
    ...overrides,
  };
}

describe("US4 useRealtimeEvents batching, no-op short-circuits, and eviction", () => {
  it("applies realtime:read_receipts_batch across multiple messages in a single transition", () => {
    const m1 = makeMsg({ id: "m-1", seen_by: [] });
    const m2 = makeMsg({ id: "m-2", seen_by: [] });
    const m3 = makeMsg({ id: "m-3", seen_by: [] });
    const list = [m1, m2, m3];

    const receiptBob = {
      user_id: "u-2",
      username: "bob",
      display_name: "Bob",
      avatar_url: null,
      seen_at: "2026-12-04T00:01:00Z",
    };
    const updated = applyReadReceiptsBatch(list, [
      { message_id: "m-1", seen_by: [receiptBob] },
      {
        message_id: "m-3",
        seen_by: [{ ...receiptBob, seen_at: "2026-12-04T00:01:05Z" }],
      },
    ]);

    expect(updated).not.toBe(list);
    expect(updated[0].seen_by).toHaveLength(1);
    expect(updated[1]).toBe(m2);
    expect(updated[2].seen_by).toHaveLength(1);

    // Same receipts applied again return identical array reference (no redundant redraw).
    const noop = applyReadReceiptsBatch(updated, [
      { message_id: "m-1", seen_by: [{ ...receiptBob }] },
    ]);
    expect(noop).toBe(updated);
  });

  it("short-circuits already-reconciled self-sent message_upsert across timeline and sidebar", () => {
    const existing = makeMsg({
      id: "m-self",
      sender_id: "u-1",
      text: "already local",
      created_at: "2026-12-04T00:00:00Z",
    });
    const list = [existing];
    const nextList = upsertMessageWithReplySync(list, { ...existing });
    expect(nextList).toBe(list);

    const convs = [
      makeConv({
        id: "c-1",
        latest_preview: "already local",
        latest_timestamp: "2026-12-04T00:00:00Z",
        updated_at: "2026-12-04T00:00:00Z",
        unread_count: 0,
      }),
    ];
    const sidebarRes = applyMessageUpsertToConversations(
      convs,
      { ...existing },
      "u-1",
      "c-1",
      new Set()
    );
    expect(sidebarRes.next).toBe(convs);

    const attentionNext = applyAttentionUpsertToConversations(
      sidebarRes.next,
      { ...existing },
      "u-1",
      "alice",
      false
    );
    expect(attentionNext).toBe(convs);
  });

  it("prunes conversation caches, bookmarks, typing, toasts, and replyingTo on removal and expiry", async () => {
    const viewCache = new ConversationViewCache();
    const mKeep = makeMsg({ id: "m-keep", conversation_id: "c-1" });
    const mExpire = makeMsg({ id: "m-exp", conversation_id: "c-1" });
    viewCache.set("c-1", {
      messages: [mKeep, mExpire],
      pinnedMessages: [],
      hasMoreHistory: false,
      syncedAt: 1,
    });
    viewCache.set("c-2", {
      messages: [makeMsg({ id: "m-2", conversation_id: "c-2" })],
      pinnedMessages: [],
      hasMoreHistory: false,
      syncedAt: 1,
    });

    viewCache.evictExpired("c-1", ["m-exp"]);
    expect(viewCache.get("c-1")?.messages.map((m) => m.id)).toEqual(["m-keep"]);

    viewCache.evict("c-2");
    expect(viewCache.get("c-2")).toBeUndefined();

    const { pruneConversationRemovalState, pruneExpiredMessageUiState } = await import(
      "../lib/timeline"
    );

    const bookmarks: SavedBookmarkDto[] = [
      {
        conversation_id: "c-1",
        conversation_title: "Chat",
        message_id: "m-exp",
        sender_id: "u-1",
        sender_display_name: "Alice",
        text_preview: "old",
        attachment_file_name: null,
        message_created_at: "2026-12-04T00:00:00Z",
        saved_at: "2026-12-04T00:00:01Z",
      },
      {
        conversation_id: "c-2",
        conversation_title: "Group",
        message_id: "m-other",
        sender_id: "u-2",
        sender_display_name: "Bob",
        text_preview: "other",
        attachment_file_name: null,
        message_created_at: "2026-12-04T00:00:00Z",
        saved_at: "2026-12-04T00:00:01Z",
      },
    ];
    const expResult = pruneExpiredMessageUiState(
      {
        bookmarks,
        replyingTo: mExpire,
        toasts: [
          {
            id: "t-1",
            conversationId: "c-1",
            conversationTitle: "Chat",
            senderDisplayName: "Alice",
            preview: "hi",
            createdAt: 1,
          },
        ],
        lightboxMessageId: "m-exp",
      },
      [{ conversation_id: "c-1", message_ids: ["m-exp"] }]
    );
    expect(expResult.bookmarks.map((b) => b.message_id)).toEqual(["m-other"]);
    expect(expResult.replyingTo).toBeNull();
    expect(expResult.lightboxMessageId).toBeNull();

    const remResult = pruneConversationRemovalState(
      {
        typingByConv: {
          "c-2": [{ user_id: "u-2", display_name: "Bob" }],
          "c-1": [],
        },
        bookmarks,
        toasts: [
          {
            id: "t-2",
            conversationId: "c-2",
            conversationTitle: "Group",
            senderDisplayName: "Bob",
            preview: "hi",
            createdAt: 1,
          },
        ],
        replyingTo: makeMsg({ id: "m-2", conversation_id: "c-2" }),
      },
      "c-2"
    );
    expect(remResult.typingByConv["c-2"]).toBeUndefined();
    expect(remResult.bookmarks.map((b) => b.conversation_id)).toEqual(["c-1"]);
    expect(remResult.toasts).toEqual([]);
    expect(remResult.replyingTo).toBeNull();
  });

  it("does not mark active-conversation incoming messages seen or zero unread while window is unfocused", () => {
    const incoming = makeMsg({
      id: "m-unfocused",
      conversation_id: "c-1",
      sender_id: "u-2",
      created_at: "2026-12-04T00:05:00Z",
    });

    expect(shouldAutoMarkIncomingSeen(incoming, "u-1", false)).toBe(false);
    expect(shouldAutoMarkIncomingSeen(incoming, "u-1", true)).toBe(true);
    expect(shouldAutoMarkIncomingSeen(incoming, "u-1", undefined)).toBe(true);
    expect(
      shouldAutoMarkIncomingSeen(makeMsg({ id: "m-own", sender_id: "u-1" }), "u-1", true)
    ).toBe(false);

    const convs = [
      makeConv({
        id: "c-1",
        unread_count: 0,
        latest_timestamp: "2026-12-04T00:00:00Z",
      }),
    ];
    const unfocusedRes = applyMessageUpsertToConversations(
      convs,
      incoming,
      "u-1",
      null,
      new Set()
    );
    expect(unfocusedRes.incrementedUnread).toBe(true);
    expect(unfocusedRes.next[0].unread_count).toBe(1);

    const focusedRes = applyMessageUpsertToConversations(
      convs,
      incoming,
      "u-1",
      "c-1",
      new Set()
    );
    expect(focusedRes.incrementedUnread).toBe(false);
    expect(focusedRes.next[0].unread_count).toBe(0);
  });
});
